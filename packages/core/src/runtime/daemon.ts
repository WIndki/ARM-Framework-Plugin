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
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { loadArmConfig, resolveStateRoot } from "@/config/arm-config";
import { normalizedPath, retryFs, writeJsonAtomic } from "@/fs/fs-utils";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import { MultimodalPartSchema } from "@/types/domain";
import { TimeoutMsSchema } from "@/types/request";
import { ArmRuntime } from "./arm-runtime";
import {
  type DaemonInfo,
  DaemonInfoSchema,
  DrainRequestSchema,
  daemonHeaders,
  daemonUrl,
  type NotifyTrajectoryRequest,
  NotifyTrajectoryRequestSchema,
  PullDeltaRequestSchema,
  type RuntimeStatus,
  readDaemonInfo,
  type WorkspaceRequest,
  WorkspaceRequestSchema,
} from "./daemon-protocol";
import { readBoundedJsonInput } from "./hook-utils";
import { runtimeKey } from "./runtime-key";
import {
  readWorkspaceStatus,
  readWorkspaceTelemetry,
} from "./workspace-control";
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

interface RuntimeEntry {
  readonly workspaceRoot: string;
  readonly scope: "workspace" | "session";
  readonly configKey: string;
  readonly runtime: Promise<ArmRuntime>;
  users: number;
}

function createDefaultReader(input: NotifyTrajectoryRequest) {
  return new JsonlTrajectoryReader(
    input.sourceId,
    path.resolve(input.workspaceRoot, input.filename),
    (record) => {
      const parsed = nativeLine.safeParse(record);
      if (!parsed.success) return null;
      const { role, parts, timestamp, text } = parsed.data;
      return {
        role,
        parts: parts ?? [{ type: "text", text: text ?? "" }],
        ...(timestamp !== undefined && { timestamp }),
      };
    },
  );
}

export class ArmDaemon {
  private readonly lock: WriterLock;
  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly trajectories = new WeakMap<
    ArmRuntime,
    Map<string, { key: string; reader: Promise<NativeTrajectoryReader> }>
  >();
  private readonly readerFactories = new Map<string, TrajectoryReaderFactory>();
  private readonly stoppedController = new AbortController();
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
    TimeoutMsSchema.parse(idleShutdownMs);
    this.lock = new WriterLock(path.join(stateRoot, "daemon.lock"));
  }

  get stoppedSignal(): AbortSignal {
    return this.stoppedController.signal;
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
    const factory =
      input.host === undefined
        ? createDefaultReader
        : this.readerFactories.get(input.host);
    if (!factory)
      throw new Error(
        `No trajectory reader factory registered for host: ${input.host}`,
      );
    let readers = this.trajectories.get(runtime);
    if (!readers) {
      readers = new Map();
      this.trajectories.set(runtime, readers);
    }
    const readerOptions = Object.entries(input.readerOptions ?? {}).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    const key = JSON.stringify([
      normalizedPath(input.workspaceRoot),
      input.filename,
      input.host,
      readerOptions,
    ]);
    const existing = readers.get(input.sourceId);
    if (existing?.key === key) return existing.reader;
    const reader = Promise.resolve().then(async () => {
      const [previous] = await Promise.allSettled(
        existing ? [existing.reader] : [],
      );
      let result: NativeTrajectoryReader;
      try {
        result = await factory(input);
        if (this.stopping) {
          await result.close?.();
          throw new Error("Daemon is shutting down");
        }
        if (result.sourceId !== input.sourceId) {
          await result.close?.();
          throw new Error(
            "Trajectory reader source does not match the request",
          );
        }
      } catch (cause) {
        if (readers.get(input.sourceId)?.reader === reader) {
          if (existing && previous?.status === "fulfilled")
            readers.set(input.sourceId, existing);
          else readers.delete(input.sourceId);
        }
        throw cause;
      }
      runtime.registerReader(result);
      if (previous?.status === "fulfilled" && previous.value !== result)
        await runtime
          .retireReader(previous.value)
          .catch((cause: unknown) => process.emitWarning(String(cause)));
      return result;
    });
    readers.set(input.sourceId, { key, reader });
    return reader;
  }

  async start(): Promise<DaemonInfo> {
    return this.lock.run(async () => {
      const existing = await readDaemonInfo(this.stateRoot, true);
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

  async stop(
    drainTimeoutMs?: number,
    signal?: AbortSignal,
    options?: { force?: boolean },
  ): Promise<boolean> {
    signal?.throwIfAborted();
    const force = options?.force === true;
    const activity = this.activity;
    if (this.stopping) return true;
    let runtimes: ArmRuntime[] = [];
    if (!force) {
      if (this.requests) return false;
      const settled = await Promise.allSettled(
        Array.from(this.runtimes.values(), (entry) => entry.runtime),
      );
      runtimes = settled.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      if (
        this.requests ||
        this.activity !== activity ||
        runtimes.some((runtime) => runtime.scheduler.busy)
      )
        return false;
      signal?.throwIfAborted();
      const drained = await Promise.allSettled(
        runtimes.map((runtime) => runtime.drain(drainTimeoutMs)),
      );
      for (const result of drained) {
        if (result.status === "rejected")
          process.emitWarning(String(result.reason));
      }
    }
    return this.lock.run(
      async () => {
        if (this.stopping) return true;
        const ownsFile =
          (await readDaemonInfo(this.stateRoot, true))?.token === this.token;
        if (
          !force &&
          (this.requests ||
            this.activity !== activity ||
            runtimes.some((runtime) => runtime.scheduler.busy))
        )
          return false;
        signal?.throwIfAborted();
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
        this.server.closeIdleConnections();
        if (force) this.server.closeAllConnections();
        const closed = Promise.allSettled(
          Array.from(this.runtimes.values(), async ({ runtime: pending }) => {
            const runtime = await pending.catch(() => undefined);
            if (!runtime) return;
            try {
              if (force) await runtime.scheduler.abort();
            } finally {
              await runtime.closeReaders();
            }
          }),
        ).then((results) => {
          for (const result of results)
            if (result.status === "rejected")
              process.emitWarning(String(result.reason));
        });
        this.runtimes.clear();
        if (force) {
          const timer = new AbortController();
          try {
            await Promise.race([
              closed,
              delay(drainTimeoutMs ?? 500, undefined, { signal: timer.signal }),
            ]);
          } finally {
            timer.abort();
          }
        } else await closed;
        this.stoppedController.abort();
        return true;
      },
      undefined,
      signal,
    );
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

  private async withRuntime<T>(
    request: WorkspaceRequest,
    action: (runtime: ArmRuntime) => Promise<T>,
  ): Promise<T> {
    const workspaceRoot = path.resolve(request.workspaceRoot);
    const config = await loadArmConfig(workspaceRoot, this.stateRoot);
    const scope = config.memoryScope;
    const key = runtimeKey(workspaceRoot, scope, request.sessionId);
    const normalizedRoot = normalizedPath(workspaceRoot);
    const configKey = JSON.stringify(config);
    for (const [otherKey, cached] of [...this.runtimes]) {
      if (
        cached.workspaceRoot !== normalizedRoot ||
        cached.scope === scope ||
        cached.users !== 0
      )
        continue;
      const runtime = await cached.runtime.catch(() => undefined);
      if (
        runtime &&
        this.runtimes.get(otherKey) === cached &&
        cached.users === 0 &&
        !runtime.scheduler.busy
      ) {
        this.runtimes.delete(otherKey);
        await runtime.closeReaders();
      }
    }
    const create = () =>
      ArmRuntime.create({
        workspaceRoot,
        ...(request.sessionId !== undefined && {
          sessionId: request.sessionId,
        }),
        stateRoot: this.stateRoot,
        preloadedConfig: config,
      });
    let entry: RuntimeEntry;
    for (;;) {
      if (this.stopping) throw new Error("Daemon is shutting down");
      const cached = this.runtimes.get(key);
      if (cached) {
        entry = cached;
        if (cached.configKey === configKey) break;
        const resolved = await cached.runtime;
        if (this.stopping) throw new Error("Daemon is shutting down");
        if (this.runtimes.get(key) !== cached) continue;
        if (resolved.scheduler.busy || cached.users > 0) break;
        entry = {
          workspaceRoot: normalizedRoot,
          scope,
          configKey,
          runtime: resolved.closeReaders().then(create),
          users: 0,
        };
      } else {
        entry = {
          workspaceRoot: normalizedRoot,
          scope,
          configKey,
          runtime: create(),
          users: 0,
        };
      }
      this.runtimes.set(key, entry);
      break;
    }
    entry.users++;
    try {
      const runtime = await entry.runtime.catch((cause: unknown) => {
        if (this.runtimes.get(key) === entry) this.runtimes.delete(key);
        throw cause;
      });
      if (this.stopping) throw new Error("Daemon is shutting down");
      return await action(runtime);
    } finally {
      entry.users--;
    }
  }

  private async runtimeStatus(input: WorkspaceRequest): Promise<RuntimeStatus> {
    const workspaceRoot = path.resolve(input.workspaceRoot);
    const config = await loadArmConfig(workspaceRoot, this.stateRoot);
    const pending = this.runtimes.get(
      runtimeKey(workspaceRoot, config.memoryScope, input.sessionId),
    );
    const runtime = await pending?.runtime.catch(() => undefined);
    return readWorkspaceStatus({
      ...input,
      workspaceRoot,
      config,
      busy: runtime?.scheduler.busy ?? false,
      daemonRunning: true,
    });
  }

  private send(response: ServerResponse, status: number, value: unknown): void {
    response.writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...(this.stopping && { connection: "close" }),
    });
    response.end(JSON.stringify(value));
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const expected = Buffer.from(`Bearer ${this.token}`);
    const given = Buffer.from(request.headers.authorization ?? "");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      this.send(response, 401, { error: "Unauthorized" });
      return;
    }
    if (this.stopping) {
      this.send(response, 503, { error: "Daemon is shutting down" });
      return;
    }
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/health") {
      this.send(response, 200, { pid: process.pid, protocolVersion: 1 });
      return;
    }
    this.requests++;
    clearTimeout(this.timer);
    try {
      const route = `${request.method} ${url.pathname}`;
      switch (route) {
        case "POST /v1/delta/pull": {
          const input = PullDeltaRequestSchema.parse(
            await readBoundedJsonInput(request, 5000, 64 * 1024),
          );
          this.send(response, 200, {
            delta: await this.withRuntime(input, (runtime) =>
              runtime.pullDelta(input.host, input.sessionId),
            ),
          });
          break;
        }
        case "POST /v1/trajectory/notify": {
          const input = NotifyTrajectoryRequestSchema.parse(
            await readBoundedJsonInput(request, 5000, 64 * 1024),
          );
          await this.withRuntime(input, async (runtime) => {
            await this.reader(runtime, input);
            await runtime.notifyTrajectory(input.sourceId);
          });
          this.send(response, 200, { ok: true });
          break;
        }
        case "POST /v1/session/drain": {
          const input = DrainRequestSchema.parse(
            await readBoundedJsonInput(request, 5000, 64 * 1024),
          );
          await this.withRuntime(input, (runtime) =>
            runtime.drain(input.timeoutMs),
          );
          this.send(response, 200, { ok: true });
          break;
        }
        case "GET /v1/telemetry": {
          const input = WorkspaceRequestSchema.parse(
            Object.fromEntries(url.searchParams),
          );
          this.send(response, 200, {
            records: await readWorkspaceTelemetry({
              ...input,
              stateRoot: this.stateRoot,
            }),
          });
          break;
        }
        case "GET /v1/status": {
          const input = WorkspaceRequestSchema.parse(
            Object.fromEntries(url.searchParams),
          );
          this.send(response, 200, await this.runtimeStatus(input));
          break;
        }
        case "POST /v1/daemon/stop": {
          this.requests--;
          try {
            const stopped = await this.stop();
            this.send(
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
          this.send(response, 404, { error: "Unknown IPC endpoint" });
      }
    } catch (cause) {
      const invalid =
        cause instanceof z.ZodError ||
        cause instanceof SyntaxError ||
        cause instanceof RangeError;
      const conflict =
        cause instanceof Error &&
        "statusCode" in cause &&
        cause.statusCode === 409;
      const status = conflict ? 409 : invalid ? 400 : 500;
      this.send(response, status, {
        error: cause instanceof Error ? cause.message : "IPC request failed",
      });
    } finally {
      this.requests--;
      this.activity++;
      this.scheduleIdle();
    }
  }
}
