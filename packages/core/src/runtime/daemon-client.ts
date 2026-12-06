import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { resolveStateRoot } from "@/config/arm-config";
import { hasErrorCode } from "@/fs/fs-utils";
import { MAX_TIMEOUT_MS, TimeoutMsSchema } from "@/types/request";
import { resolveArmCommand, windowsBatchArguments } from "./arm-command";
import {
  AckResponseSchema,
  type DaemonInfo,
  DeltaResponseSchema,
  type DrainRequest,
  DrainRequestSchema,
  daemonHeaders,
  daemonUrl,
  HealthResponseSchema,
  type NotifyTrajectoryRequest,
  NotifyTrajectoryRequestSchema,
  type PullDeltaRequest,
  PullDeltaRequestSchema,
  RuntimeStatusSchema,
  readDaemonInfo,
  TelemetryResponseSchema,
  type WorkspaceRequest,
  WorkspaceRequestSchema,
} from "./daemon-protocol";

export interface ArmDaemonClientOptions {
  stateRoot?: string;
  entrypoint?: string | (() => string | undefined);
  idleShutdownMs?: number;
}

export class ArmDaemonClient {
  private starting: Promise<DaemonInfo> | undefined;
  private readonly stateRoot: string;

  constructor(private readonly options: ArmDaemonClientOptions = {}) {
    TimeoutMsSchema.optional().parse(options.idleShutdownMs);
    this.stateRoot = options.stateRoot ?? resolveStateRoot();
  }

  async status(): Promise<DaemonInfo | undefined> {
    const info = await readDaemonInfo(this.stateRoot, true);
    if (!info) return undefined;
    const response = await fetch(daemonUrl(info, "/health"), {
      headers: daemonHeaders(info),
      signal: AbortSignal.timeout(750),
    }).catch((cause: unknown) => {
      if (
        connectionInterrupted(cause) ||
        (cause instanceof Error && cause.name === "TimeoutError")
      )
        return undefined;
      throw cause;
    });
    if (!response?.ok) return undefined;
    return HealthResponseSchema.parse(await response.json()).pid === info.pid
      ? info
      : undefined;
  }

  start(): Promise<DaemonInfo> {
    this.starting ??= this.launch().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async launch(): Promise<DaemonInfo> {
    const current = await this.status();
    if (current) return current;
    const entrypoint =
      typeof this.options.entrypoint === "function"
        ? this.options.entrypoint()
        : (this.options.entrypoint ?? process.env.ARM_CLI_ENTRYPOINT);
    const env = {
      ...process.env,
      ARM_STATE_DIR: this.stateRoot,
      ...(this.options.idleShutdownMs !== undefined && {
        ARM_DAEMON_IDLE_MS: String(this.options.idleShutdownMs),
      }),
    };
    const launch = entrypoint
      ? {
          kind: "executable" as const,
          command: process.execPath,
          prefixArgs: [entrypoint],
        }
      : resolveArmCommand(env);
    const args = ["daemon", "serve"];
    const child = spawn(
      launch.command,
      launch.kind === "batch"
        ? windowsBatchArguments(launch.batchPath, args, env)
        : [...launch.prefixArgs, ...args],
      {
        env,
        windowsVerbatimArguments: launch.kind === "batch",
        windowsHide: true,
        detached: true,
        stdio: "ignore",
      },
    );
    child.unref();
    const controller = new AbortController();
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      controller.abort(
        new Error(
          `ARM daemon exited before becoming ready (${signal ?? code})`,
        ),
      );
    };
    const onError = (cause: Error) => controller.abort(cause);
    child.once("exit", onExit);
    child.once("error", onError);
    try {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const ready = await this.status();
        if (ready) return ready;
        controller.signal.throwIfAborted();
        await delay(40, undefined, { signal: controller.signal });
      }
      throw new Error("ARM daemon did not become ready");
    } catch (cause) {
      const ready = await this.status();
      if (ready) return ready;
      controller.signal.throwIfAborted();
      throw cause;
    } finally {
      child.off("exit", onExit);
      child.off("error", onError);
    }
  }

  async pullDelta(input: PullDeltaRequest): Promise<string | null> {
    return (
      await this.request(
        "/v1/delta/pull",
        DeltaResponseSchema,
        PullDeltaRequestSchema.parse(input),
      )
    ).delta;
  }

  async notifyTrajectory(input: NotifyTrajectoryRequest): Promise<void> {
    await this.request(
      "/v1/trajectory/notify",
      AckResponseSchema,
      NotifyTrajectoryRequestSchema.parse(input),
    );
  }

  async drain(input: DrainRequest): Promise<void> {
    const request = DrainRequestSchema.parse(input);
    await this.request(
      "/v1/session/drain",
      AckResponseSchema,
      request,
      request.timeoutMs,
    );
  }

  private async request<T>(
    route: string,
    schema: z.ZodType<T>,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.send(
          await this.start(),
          route,
          schema,
          body,
          timeoutMs,
        );
      } catch (cause) {
        if (
          attempt >= 1 ||
          (!connectionInterrupted(cause) && !(cause instanceof ClosingDaemon))
        )
          throw cause;
      }
    }
  }

  private async send<T>(
    info: DaemonInfo,
    route: string,
    schema: z.ZodType<T>,
    body?: unknown,
    timeoutMs = 30_000,
  ): Promise<T> {
    const response = await fetch(daemonUrl(info, route), {
      headers: daemonHeaders(info),
      signal: AbortSignal.timeout(Math.min(timeoutMs + 1000, MAX_TIMEOUT_MS)),
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    });
    if (
      response.status === 503 ||
      (route === "/v1/daemon/stop" && response.status === 409)
    ) {
      await response.body?.cancel();
      throw new ClosingDaemon();
    }
    const value: unknown = await response.json();
    if (!response.ok) {
      const error = new Error(
        z.object({ error: z.string() }).parse(value).error,
      );
      if (response.status === 409)
        throw Object.assign(error, { statusCode: 409 });
      throw error;
    }
    return schema.parse(value);
  }

  async stop(): Promise<boolean> {
    const info = await this.status();
    if (!info) return false;
    try {
      await this.send(info, "/v1/daemon/stop", AckResponseSchema, {});
    } catch (cause) {
      if (!(cause instanceof ClosingDaemon) && !connectionInterrupted(cause))
        throw cause;
      return false;
    }
    return true;
  }

  async telemetry(input: WorkspaceRequest) {
    return (
      await this.request(
        `/v1/telemetry?${workspaceQuery(input)}`,
        TelemetryResponseSchema,
      )
    ).records;
  }

  async runtimeStatus(input: WorkspaceRequest) {
    const query = workspaceQuery(input);
    const info = await this.status();
    if (!info) return undefined;
    return this.send(info, `/v1/status?${query}`, RuntimeStatusSchema).catch(
      (cause: unknown) => {
        if (!connectionInterrupted(cause) && !(cause instanceof ClosingDaemon))
          throw cause;
        return undefined;
      },
    );
  }
}

class ClosingDaemon extends Error {}

function workspaceQuery(input: WorkspaceRequest): string {
  const valid = WorkspaceRequestSchema.parse(input);
  return new URLSearchParams({
    workspaceRoot: valid.workspaceRoot,
    ...(valid.sessionId !== undefined && { sessionId: valid.sessionId }),
  }).toString();
}

function connectionInterrupted(cause: unknown): boolean {
  return (
    cause instanceof TypeError &&
    ["ECONNREFUSED", "ECONNRESET", "UND_ERR_SOCKET"].some((code) =>
      hasErrorCode(cause.cause, code),
    )
  );
}
