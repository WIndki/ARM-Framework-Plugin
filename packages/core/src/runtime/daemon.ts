import { Buffer } from "node:buffer";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { z } from "zod";
import { loadArmConfig, resolveStateRoot } from "@/config/arm-config";
import {
  normalizedPath,
  readOptionalText,
  retryFs,
  writeJsonAtomic,
} from "@/fs/fs-utils";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import { MultimodalPartSchema } from "@/types/domain";
import { ObsidianVault } from "@/vault/obsidian-vault";
import { ArmRuntime } from "./arm-runtime";
import {
  type DaemonInfo,
  DaemonInfoSchema,
  DrainRequestSchema,
  type NotifyTrajectoryRequest,
  NotifyTrajectoryRequestSchema,
  PullDeltaRequestSchema,
  type RuntimeStatus,
  type WorkspaceRequest,
  WorkspaceRequestSchema,
} from "./daemon-protocol";
import { StateStore } from "./state-store";
import { summarizeRuntimeDiagnostics, TelemetryCollector } from "./telemetry";
import { WriterLock } from "./writer-lock";

const nativeLine = z
  .object({
    role: z.enum(["user", "assistant", "tool", "system"]),
    text: z.string().optional(),
    parts: z.array(MultimodalPartSchema).optional(),
    timestamp: z.string().min(1).optional(),
  })
  .refine((record) => record.text !== undefined || record.parts !== undefined);

export type TrajectoryReaderFactory = (
  request: NotifyTrajectoryRequest,
) => NativeTrajectoryReader | Promise<NativeTrajectoryReader>;

function createDefaultReader(input: NotifyTrajectoryRequest) {
  return new JsonlTrajectoryReader(input.sourceId, input.filename, (record) => {
    const parsed = nativeLine.safeParse(record);
    if (!parsed.success) return null;
    const { role, parts, timestamp, text } = parsed.data;
    return {
      role,
      parts: parts ?? [{ type: "text", text: text ?? "" }],
      ...(timestamp !== undefined && { timestamp }),
    };
  });
}

export async function readDaemonInfo(
  stateRoot: string,
): Promise<DaemonInfo | undefined> {
  const raw = await readOptionalText(path.join(stateRoot, "daemon.json"));
  return raw === undefined
    ? undefined
    : DaemonInfoSchema.parse(JSON.parse(raw));
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    size += buffer.length;
    if (size > 64 * 1024) throw new SyntaxError("IPC body exceeds 64 KiB");
    chunks.push(buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function send(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(value));
}

export class ArmDaemon {
  private readonly lock: WriterLock;
  private readonly runtimes = new Map<string, Promise<ArmRuntime>>();
  private readonly trajectories = new WeakMap<
    ArmRuntime,
    Map<string, { key: string; reader: Promise<NativeTrajectoryReader> }>
  >();
  private readonly readerFactories = new Map<string, TrajectoryReaderFactory>();
  private readonly token = randomBytes(32).toString("hex");
  private readonly server = createServer((request, response) => {
    void this.handle(request, response);
  });
  private timer: ReturnType<typeof setTimeout> | undefined;
  private requests = 0;
  private stopping = false;
  private activity = 0;

  constructor(
    readonly stateRoot = resolveStateRoot(),
    private readonly idleShutdownMs = 120_000,
  ) {
    z.int().positive().max(2_147_483_647).parse(idleShutdownMs);
    this.lock = new WriterLock(path.join(stateRoot, "daemon.lock"));
  }

  registerReaderFactory(host: string, factory: TrajectoryReaderFactory): void {
    const name = z
      .string()
      .trim()
      .min(1)
      .regex(/^[^:]+$/u)
      .parse(host);
    if (this.readerFactories.has(name))
      throw new Error(`Duplicate trajectory reader factory: ${name}`);
    this.readerFactories.set(name, factory);
  }

  private async reader(runtime: ArmRuntime, input: NotifyTrajectoryRequest) {
    let readers = this.trajectories.get(runtime);
    if (!readers) {
      readers = new Map();
      this.trajectories.set(runtime, readers);
    }
    const filename =
      input.host === "hermes" && input.filename === "state.db"
        ? input.filename
        : path.resolve(input.workspaceRoot, input.filename);
    const readerOptions = Object.fromEntries(
      Object.entries(input.readerOptions ?? {})
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => [
          key,
          key.toLowerCase().includes("path") ||
          key.toLowerCase().includes("file")
            ? normalizedPath(value)
            : value,
        ]),
    );
    const key = JSON.stringify([
      normalizedPath(filename),
      input.host,
      readerOptions,
    ]);
    const existing = readers.get(input.sourceId);
    if (existing?.key === key) return existing.reader;
    const factory =
      (input.host && this.readerFactories.get(input.host)) ||
      createDefaultReader;
    const reader = Promise.resolve().then(async () => {
      const result = await factory({ ...input, filename });
      if (result.sourceId !== input.sourceId)
        throw new Error("Trajectory reader source does not match the request");
      return result;
    });
    readers.set(input.sourceId, { key, reader });
    try {
      return await reader;
    } catch (error) {
      if (readers.get(input.sourceId)?.reader === reader)
        readers.delete(input.sourceId);
      throw error;
    }
  }

  async start(): Promise<DaemonInfo> {
    return this.lock.run(async () => {
      const existing = await readDaemonInfo(this.stateRoot);
      if (existing) {
        const health = await fetch(daemonUrl(existing, "/health"), {
          headers: daemonHeaders(existing),
          signal: AbortSignal.timeout(1000),
        }).catch(() => undefined);
        if (health?.ok) throw new Error("An ARM daemon is already running");
      }
      this.server.listen(0, "127.0.0.1");
      await once(this.server, "listening");
      try {
        const address = this.server.address();
        if (!address || typeof address === "string")
          throw new Error("ARM daemon has no TCP address");
        const info = DaemonInfoSchema.parse({
          pid: process.pid,
          port: address.port,
          token: this.token,
          startedAt: new Date().toISOString(),
          protocolVersion: 1,
        });
        await writeJsonAtomic(path.join(this.stateRoot, "daemon.json"), info);
        this.scheduleIdle();
        return info;
      } catch (cause) {
        this.server.close();
        throw cause;
      }
    });
  }

  async stop(): Promise<boolean> {
    const activity = this.activity;
    if (this.stopping) return true;
    if (this.requests) return false;
    const runtimes = await Promise.all(this.runtimes.values());
    if (
      this.requests ||
      this.activity !== activity ||
      runtimes.some((runtime) => runtime.scheduler.busy)
    )
      return false;
    const drained = await Promise.allSettled(
      runtimes.map((runtime) => runtime.drain()),
    );
    for (const result of drained) {
      if (result.status === "rejected")
        process.emitWarning(String(result.reason));
    }
    return this.lock.run(async () => {
      if (this.stopping) return true;
      const ownsFile =
        (await readDaemonInfo(this.stateRoot))?.token === this.token;
      if (
        this.requests ||
        this.activity !== activity ||
        runtimes.some((runtime) => runtime.scheduler.busy)
      )
        return false;
      this.stopping = true;
      try {
        if (ownsFile)
          await retryFs(() =>
            rm(path.join(this.stateRoot, "daemon.json"), { force: true }),
          );
      } catch (cause) {
        this.stopping = false;
        throw cause;
      }
      clearTimeout(this.timer);
      this.server.close();
      return true;
    });
  }

  private scheduleIdle(): void {
    clearTimeout(this.timer);
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      void this.stop()
        .then((stopped) => {
          if (!stopped) this.scheduleIdle();
        })
        .catch((cause: unknown) => {
          process.emitWarning(String(cause));
          this.scheduleIdle();
        });
    }, this.idleShutdownMs);
  }

  private async runtime(request: WorkspaceRequest): Promise<ArmRuntime> {
    const workspaceRoot = path.resolve(request.workspaceRoot);
    const config = await loadArmConfig(workspaceRoot, this.stateRoot);
    const key = this.runtimeKey(
      workspaceRoot,
      config.memoryScope,
      request.sessionId,
    );
    let pending = this.runtimes.get(key);
    if (!pending) {
      pending = ArmRuntime.create({
        workspaceRoot,
        ...(request.sessionId !== undefined && {
          sessionId: request.sessionId,
        }),
        stateRoot: this.stateRoot,
        config,
      });
      this.runtimes.set(key, pending);
      pending.catch(() => this.runtimes.delete(key));
    }
    return pending;
  }

  private runtimeKey(
    workspaceRoot: string,
    scope: "workspace" | "session",
    sessionId: string | undefined,
  ): string {
    return JSON.stringify([
      normalizedPath(workspaceRoot),
      scope === "session" ? sessionId : null,
    ]);
  }

  private async runtimeStatus(input: WorkspaceRequest): Promise<RuntimeStatus> {
    const workspaceRoot = path.resolve(input.workspaceRoot);
    const config = await loadArmConfig(workspaceRoot, this.stateRoot);
    const pending = this.runtimes.get(
      this.runtimeKey(workspaceRoot, config.memoryScope, input.sessionId),
    );
    if (pending) {
      const status = await (await pending).status();
      return {
        ...status,
        diagnostics: { ...status.diagnostics, daemonRunning: true },
      };
    }
    const vault = new ObsidianVault({
      workspaceRoot,
      memoryScope: config.memoryScope,
      ...(input.sessionId !== undefined && { sessionId: input.sessionId }),
    });
    const directory = path.join(vault.memoryDirectory, ".state");
    const [state, records] = await Promise.all([
      new StateStore(directory).readReadonly(),
      new TelemetryCollector(directory).readReadonly(),
    ]);
    return {
      enabled: config.enabled,
      busy: false,
      ...state,
      diagnostics: summarizeRuntimeDiagnostics({
        enabled: config.enabled,
        busy: false,
        state,
        records,
        daemonRunning: true,
      }),
    };
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const given = Buffer.from(request.headers.authorization ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      send(response, 401, { error: "Unauthorized" });
      return;
    }
    if (this.stopping) {
      send(response, 503, { error: "Daemon is shutting down" });
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/health") {
      send(response, 200, { pid: process.pid, protocolVersion: 1 });
      return;
    }
    this.requests++;
    clearTimeout(this.timer);
    try {
      const route = `${request.method} ${url.pathname}`;
      switch (route) {
        case "POST /v1/delta/pull": {
          const input = PullDeltaRequestSchema.parse(await readBody(request));
          send(response, 200, {
            delta: await (await this.runtime(input)).pullDelta(
              input.host,
              input.sessionId,
            ),
          });
          break;
        }
        case "POST /v1/trajectory/notify": {
          const input = NotifyTrajectoryRequestSchema.parse(
            await readBody(request),
          );
          const runtime = await this.runtime(input);
          runtime.registerReader(await this.reader(runtime, input));
          await runtime.notifyTrajectory(input.sourceId);
          send(response, 200, { ok: true });
          break;
        }
        case "POST /v1/session/drain": {
          const input = DrainRequestSchema.parse(await readBody(request));
          await (await this.runtime(input)).drain(input.timeoutMs);
          send(response, 200, { ok: true });
          break;
        }
        case "GET /v1/telemetry": {
          const input = WorkspaceRequestSchema.parse(
            Object.fromEntries(url.searchParams),
          );
          send(response, 200, {
            records: await (await this.runtime(input)).telemetry(),
          });
          break;
        }
        case "GET /v1/status": {
          const input = WorkspaceRequestSchema.parse(
            Object.fromEntries(url.searchParams),
          );
          send(response, 200, await this.runtimeStatus(input));
          break;
        }
        case "POST /v1/daemon/stop": {
          this.requests--;
          try {
            const stopped = await this.stop();
            send(
              response,
              stopped ? 200 : 409,
              stopped ? { ok: true } : { error: "Daemon has active work" },
            );
          } finally {
            this.requests++;
          }
          break;
        }
        default:
          send(response, 404, { error: "Unknown IPC endpoint" });
      }
    } catch (cause) {
      const invalid =
        cause instanceof z.ZodError || cause instanceof SyntaxError;
      send(response, invalid ? 400 : 500, {
        error: cause instanceof Error ? cause.message : "IPC request failed",
      });
    } finally {
      this.requests--;
      this.activity++;
      this.scheduleIdle();
    }
  }
}

export function daemonUrl(info: DaemonInfo, route: string): string {
  return `http://127.0.0.1:${info.port}${route}`;
}

export function daemonHeaders(info: DaemonInfo) {
  return {
    authorization: `Bearer ${info.token}`,
    "content-type": "application/json",
  };
}
