import path from "node:path";
import type { ArmRuntime, NativeTrajectoryReader } from "@arm/core";
import { asRecord, JsonlTrajectoryReader } from "@arm/core";
import { z } from "zod";
import { DshJsonlNormalizer } from "./normalizer";

export const name = "arm-memory";
export const inject = ["sessions"] as const;

export interface CordisContext {
  on(event: string, handler: (...args: readonly unknown[]) => unknown): unknown;
  effect?(setup: () => undefined | (() => void)): unknown;
  get?<T>(key: string): T;
}

const sessionSchema = z
  .object({
    id: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    filename: z.string().min(1).optional(),
  })
  .passthrough();

function sessionFrom(value: unknown) {
  const record = asRecord(value);
  if (!record) return undefined;
  const agent = asRecord(record.agent);
  const session =
    asRecord(record.session) ?? asRecord(agent?.session) ?? record;
  const parsed = sessionSchema.safeParse(session);
  if (!parsed.success) return undefined;
  return {
    id: parsed.data.id ?? parsed.data.sessionId,
    path: parsed.data.path ?? parsed.data.filename,
  };
}

export interface DshRuntimeOptions {
  readonly runtime?: ArmRuntime;
  readonly sourceId?: string;
  readonly filename?: string;
}

export function createDshTrajectoryReader(
  options: DshRuntimeOptions,
): NativeTrajectoryReader {
  if (options.sourceId === undefined || options.filename === undefined)
    throw new Error(
      "DSH sourceId and filename are required for trajectory reading",
    );
  return new JsonlTrajectoryReader(
    options.sourceId,
    path.resolve(options.filename),
    DshJsonlNormalizer,
  );
}

export function apply(ctx: CordisContext, options?: DshRuntimeOptions): void {
  const runtime = options?.runtime ?? ctx.get?.<ArmRuntime>("armRuntime");
  if (runtime === undefined) throw new Error("DSH ARM runtime is unavailable");
  const sessions = sessionFrom(ctx.get?.<unknown>("sessions"));
  let sourceId = options?.sourceId ?? "dsh";
  let filename = options?.filename;
  if (sessions?.id !== undefined) sourceId = options?.sourceId ?? sessions.id;
  filename ??= sessions?.path;
  if (filename !== undefined) {
    runtime.registerReader(
      createDshTrajectoryReader({ sourceId, filename, runtime }),
    );
  }
  const settle = (task: Promise<unknown>) => {
    void task.catch(() => undefined);
  };
  const before = async (event?: unknown) => {
    const value = sessionFrom(event);
    if (value?.path !== undefined && value.path !== filename) {
      sourceId = options?.sourceId ?? value.id ?? sourceId;
      filename = value.path;
      runtime.registerReader(
        createDshTrajectoryReader({ sourceId, filename, runtime }),
      );
    }
    const sessionId = value?.id ?? sourceId;
    const delta = await runtime.pullDelta("dsh", sessionId);
    return delta === null ? undefined : { prependContext: delta };
  };
  const notify = () => {
    settle(runtime.notifyTrajectory(sourceId));
  };
  ctx.on("agent/pre-step", before);
  ctx.on("tools/post-execute", notify);
  ctx.on("agent/turn-stopping", notify);
  ctx.effect?.(() => () => {
    settle(runtime.drain(2000));
    return undefined;
  });
}

export { DshJsonlNormalizer } from "./normalizer";
