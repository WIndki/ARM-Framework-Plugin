import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { resolveStateRoot } from "@/config/arm-config";
import { hasErrorCode } from "@/fs/fs-utils";
import { daemonHeaders, daemonUrl, readDaemonInfo } from "./daemon";
import {
  AckResponseSchema,
  type DaemonInfo,
  DeltaResponseSchema,
  type DrainRequest,
  DrainRequestSchema,
  HealthResponseSchema,
  type NotifyTrajectoryRequest,
  NotifyTrajectoryRequestSchema,
  type PullDeltaRequest,
  PullDeltaRequestSchema,
  RuntimeStatusSchema,
  TelemetryResponseSchema,
  type WorkspaceRequest,
  WorkspaceRequestSchema,
} from "./daemon-protocol";
import { WriterLock } from "./writer-lock";

export class ArmDaemonClient {
  private readonly launchLock: WriterLock;
  private readonly daemonLock: WriterLock;
  private readonly stateRoot: string;

  constructor(
    private readonly options: {
      stateRoot?: string;
      entrypoint?: string;
      idleShutdownMs?: number;
    } = {},
  ) {
    this.stateRoot = options.stateRoot ?? resolveStateRoot();
    this.launchLock = new WriterLock(
      path.join(this.stateRoot, "daemon-launch.lock"),
    );
    this.daemonLock = new WriterLock(path.join(this.stateRoot, "daemon.lock"));
  }

  async status(): Promise<DaemonInfo | undefined> {
    const info = await readDaemonInfo(this.stateRoot);
    if (!info) return undefined;
    const response = await fetch(daemonUrl(info, "/health"), {
      headers: daemonHeaders(info),
      signal: AbortSignal.timeout(750),
    }).catch((cause: unknown) => {
      if (
        connectionRefused(cause) ||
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

  async start(): Promise<DaemonInfo> {
    const current = await this.status();
    if (current) return current;
    return this.launchLock.run(async () => {
      const current = await this.daemonLock.run(() => this.status());
      if (current) return current;
      if (!this.options.entrypoint)
        throw new Error("A CLI entrypoint is required to start the ARM daemon");
      const child = spawn(
        process.execPath,
        [this.options.entrypoint, "daemon", "serve"],
        {
          env: {
            ...process.env,
            ARM_STATE_DIR: this.stateRoot,
            ...(this.options.idleShutdownMs !== undefined && {
              ARM_DAEMON_IDLE_MS: String(this.options.idleShutdownMs),
            }),
          },
          windowsHide: true,
          detached: true,
          stdio: "ignore",
        },
      );
      await once(child, "spawn");
      child.unref();
      const deadline = Date.now() + 10_000;
      while (
        Date.now() < deadline &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        const ready = await this.status();
        if (ready) return ready;
        await delay(40);
      }
      throw new Error("ARM daemon did not become ready");
    });
  }

  async stop(): Promise<boolean> {
    const info = await this.status();
    if (!info) return false;
    try {
      await this.send(info, "/v1/daemon/stop", AckResponseSchema, {});
    } catch (cause) {
      if (!(cause instanceof ClosingDaemon) && !connectionRefused(cause))
        throw cause;
      return false;
    }
    return true;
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
    await this.request(
      "/v1/session/drain",
      AckResponseSchema,
      DrainRequestSchema.parse(input),
      input.timeoutMs,
    );
  }

  async telemetry(input: WorkspaceRequest) {
    return (
      await this.request(
        "/v1/telemetry?" + workspaceQuery(input),
        TelemetryResponseSchema,
      )
    ).records;
  }

  async runtimeStatus(input: WorkspaceRequest) {
    const query = workspaceQuery(input);
    const info = await this.status();
    if (!info) return undefined;
    return this.send(info, "/v1/status?" + query, RuntimeStatusSchema).catch(
      (cause: unknown) => {
        if (!connectionRefused(cause) && !(cause instanceof ClosingDaemon))
          throw cause;
        return undefined;
      },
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
          (!connectionRefused(cause) && !(cause instanceof ClosingDaemon))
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
      signal: AbortSignal.timeout(Math.min(timeoutMs + 1000, 2_147_483_647)),
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    });
    if (response.status === 503) throw new ClosingDaemon();
    const value: unknown = await response.json();
    if (!response.ok)
      throw new Error(z.object({ error: z.string() }).parse(value).error);
    return schema.parse(value);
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

function connectionRefused(cause: unknown): boolean {
  return (
    cause instanceof TypeError && hasErrorCode(cause.cause, "ECONNREFUSED")
  );
}
