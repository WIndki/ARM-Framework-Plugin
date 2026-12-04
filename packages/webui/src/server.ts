import { once } from "node:events";
import { readFile, realpath, stat } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hasErrorCode, isContained, resolveStateRoot } from "@windki/arm-core";
import { z } from "zod";
import { handleApiRequest } from "./routes";

const staticHeaders = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};
const contentTypes = new Map([
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".ico", "image/x-icon"],
  [".json", "application/json; charset=utf-8"],
  [".woff2", "font/woff2"],
]);

async function resolveClientDir(): Promise<string> {
  for (const url of [
    new URL("./client", import.meta.url),
    new URL("../dist/client", import.meta.url),
  ]) {
    const directory = fileURLToPath(url);
    try {
      if ((await stat(path.join(directory, "index.html"))).isFile())
        return await realpath(directory);
    } catch (cause) {
      if (!hasErrorCode(cause, "ENOENT")) throw cause;
    }
  }
  throw new Error(
    "WebUI client build is missing. Build @windki/arm-webui first.",
  );
}

async function readStaticFile(directory: string, relativePath: string) {
  const filename = path.resolve(directory, relativePath);
  if (!isContained(directory, filename)) return undefined;
  try {
    const canonical = await realpath(filename);
    if (!isContained(directory, canonical) || !(await stat(canonical)).isFile())
      return undefined;
    return await readFile(canonical);
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT") || hasErrorCode(cause, "ENOTDIR"))
      return undefined;
    throw cause;
  }
}

export interface ArmWebUiServerOptions {
  readonly workspaceRoot?: string;
  readonly stateRoot?: string;
  readonly homeDir?: string;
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
  private readonly homeDir: string | undefined;
  private clientDir: string | undefined;

  constructor(options: ArmWebUiServerOptions = {}) {
    this.workspaceRoot = path.resolve(options.workspaceRoot ?? process.cwd());
    this.stateRoot = path.resolve(options.stateRoot ?? resolveStateRoot());
    this.homeDir = options.homeDir;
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
      this.clientDir = await resolveClientDir();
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
      let pathname: string;
      try {
        const target = request.url ?? "/";
        pathname = decodeURIComponent(target.split("?", 1)[0] ?? "");
        // URL 会归一化点路径，先检查原始请求目标才能拒绝越界路径。
        if (
          !pathname.startsWith("/") ||
          pathname.startsWith("//") ||
          pathname.includes("\\") ||
          pathname.includes("\0") ||
          pathname.split("/").includes("..")
        )
          throw new URIError("Unsafe path");
        url = new URL(target, "http://127.0.0.1");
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
        if (!this.clientDir) throw new Error("WebUI client is unavailable");
        const html = await readStaticFile(this.clientDir, "index.html");
        if (!html) {
          response.writeHead(404, staticHeaders);
          response.end("Not found");
          return;
        }
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          ...staticHeaders,
          "content-security-policy":
            "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'",
        });
        const escapedWorkspace = this.workspaceRoot
          .replaceAll("&", "&amp;")
          .replaceAll('"', "&quot;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;");
        response.end(
          html
            .toString("utf8")
            .replace(
              "</head>",
              () =>
                `<meta name="arm-workspace" content="${escapedWorkspace}"></head>`,
            ),
        );
        return;
      }
      if (url.pathname.startsWith("/api/")) {
        await handleApiRequest(request, response, url, {
          workspaceRoot: this.workspaceRoot,
          stateRoot: this.stateRoot,
          ...(this.homeDir !== undefined && { homeDir: this.homeDir }),
        });
        return;
      }
      if (request.method === "GET" && this.clientDir) {
        const type = contentTypes.get(path.extname(pathname).toLowerCase());
        const asset =
          type && (await readStaticFile(this.clientDir, pathname.slice(1)));
        if (asset) {
          response.writeHead(200, { ...staticHeaders, "content-type": type });
          response.end(asset);
          return;
        }
      }
      response.writeHead(404, staticHeaders);
      response.end("Not found");
    } catch {
      if (!response.headersSent) {
        response.writeHead(500, { "cache-control": "no-store" });
        response.end("Request failed");
      } else response.destroy();
    }
  }
}
