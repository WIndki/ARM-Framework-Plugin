import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { resolveStateRoot } from "@windki/arm-core";
import { z } from "zod";
import { handleApiRequest } from "./routes";
import { app, html, styles } from "./ui";

export interface ArmWebUiServerOptions {
  readonly workspaceRoot?: string;
  readonly stateRoot?: string;
  readonly port?: number;
}

export class ArmWebUiServer {
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private started = false;
  private starting = false;
  private boundPort: number | undefined;
  private closePromise: Promise<void> | undefined;
  readonly workspaceRoot: string;
  readonly stateRoot: string;
  private readonly configuredPort: number;

  constructor(options: ArmWebUiServerOptions = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.stateRoot = path.resolve(options.stateRoot ?? resolveStateRoot());
    this.configuredPort = z
      .int()
      .min(0)
      .max(65535)
      .parse(options.port ?? 4318);
  }

  get port(): number {
    return this.boundPort ?? this.configuredPort;
  }

  async start(): Promise<string> {
    if (this.started || this.server.listening || this.starting)
      throw new Error("WebUI server is already started");
    this.starting = true;
    try {
      this.server.listen(this.configuredPort, "127.0.0.1");
      await once(this.server, "listening");
      const address = this.server.address();
      if (!address || typeof address === "string")
        throw new Error("WebUI server has no TCP address");
      this.boundPort = address.port;
      this.started = true;
      return `http://127.0.0.1:${address.port}`;
    } catch (cause) {
      if (this.server.listening)
        await new Promise<void>((resolve) => {
          this.server.close(() => resolve());
        });
      this.boundPort = undefined;
      this.started = false;
      throw cause;
    } finally {
      this.starting = false;
    }
  }

  get address(): string | undefined {
    if (!this.started) return undefined;
    return `http://127.0.0.1:${this.port}`;
  }

  async close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    if (!this.started) return;
    this.closePromise = new Promise<void>((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()));
    }).finally(() => {
      this.started = false;
      this.boundPort = undefined;
      this.closePromise = undefined;
    });
    return this.closePromise;
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      if (
        request.socket.remoteAddress !== "127.0.0.1" &&
        request.socket.remoteAddress !== "::ffff:127.0.0.1"
      ) {
        response.writeHead(403, { "cache-control": "no-store" });
        response.end("Forbidden");
        return;
      }
      let url: URL;
      try {
        url = new URL(request.url ?? "/", "http://127.0.0.1");
      } catch {
        response.writeHead(400, { "cache-control": "no-store" });
        response.end("Invalid request URL");
        return;
      }
      const host = request.headers.host?.toLowerCase();
      const port = this.port;
      if (host !== "127.0.0.1:" + port && host !== "localhost:" + port) {
        response.writeHead(400, { "cache-control": "no-store" });
        response.end("Invalid Host header");
        return;
      }
      if (request.method === "GET" && url.pathname === "/") {
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy":
            "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'",
          "x-content-type-options": "nosniff",
        });
        const escapedWorkspace = this.workspaceRoot
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
        response.end(
          html.replace(
            "</head>",
            () =>
              `<meta name="arm-workspace" content="${escapedWorkspace}"></head>`,
          ),
        );
        return;
      }
      if (request.method === "GET" && url.pathname === "/app.js") {
        response.writeHead(200, {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        response.end(app);
        return;
      }
      if (request.method === "GET" && url.pathname === "/styles.css") {
        response.writeHead(200, {
          "content-type": "text/css; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        response.end(styles);
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        await handleApiRequest(request, response, url, {
          workspaceRoot: this.workspaceRoot,
          stateRoot: this.stateRoot,
        });
        return;
      }
      response.writeHead(404, { "cache-control": "no-store" });
      response.end("Not found");
    } catch {
      if (!response.headersSent) {
        response.writeHead(500, { "cache-control": "no-store" });
        response.end("Request failed");
      } else response.destroy();
    }
  }
}
