import path from "node:path";
import type {
  ArmRuntime,
  JsonlLineNormalizer,
  NativeTrajectoryReader,
} from "@windki/arm-core";
import {
  asRecord,
  JsonlTrajectoryReader,
  normalizeMessageBlocks,
} from "@windki/arm-core";
import { z } from "zod";

export interface OpenClawPluginApi {
  readonly runtime?: ArmRuntime;
  readonly pluginConfig?: unknown;
  on(
    event: string,
    handler: (event: unknown, context: Record<string, unknown>) => unknown,
  ): void;
}

export interface OpenClawPluginEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  register(api: OpenClawPluginApi): void;
}

export const OpenClawPluginConfigSchema = z.strictObject({
  memorizerProvider: z
    .enum(["openai", "anthropic", "openai-compatible"])
    .default("openai"),
  memorizerModel: z.string().optional(),
  baseUrl: z.url().optional(),
  apiKeyEnv: z.string().default("OPENAI_API_KEY"),
  memoryScope: z.enum(["workspace", "session"]).default("workspace"),
  maxDeltaChars: z.number().int().positive().default(6000),
  maxActiveLines: z.number().int().positive().default(300),
  maxActiveBytes: z.number().int().positive().default(32768),
  maxVerificationRetries: z.number().int().nonnegative().default(3),
});

export const OpenClawJsonlNormalizer: JsonlLineNormalizer = (value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return null;
  const input = asRecord(value);
  if (!input) return null;
  const inputRecord = input as {
    role?: unknown;
    content?: unknown;
    text?: unknown;
    message?: unknown;
  };
  const nested = asRecord(inputRecord.message) as
    | { role?: unknown; content?: unknown; text?: unknown }
    | undefined;
  const record = nested ?? inputRecord;
  const role = record.role;
  if (
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "system"
  )
    return null;
  const parts = normalizeMessageBlocks(record.content ?? record.text);
  return parts.length === 0 ? null : { role, parts };
};

export interface OpenClawTrajectoryReaderOptions {
  readonly sourceId: string;
  readonly sessionFile: string;
}
export function createOpenClawTrajectoryReader(
  options: OpenClawTrajectoryReaderOptions,
): NativeTrajectoryReader {
  return new JsonlTrajectoryReader(
    options.sourceId,
    path.resolve(options.sessionFile),
    OpenClawJsonlNormalizer,
  );
}

export function resolveOpenClawSessionFile(input: {
  readonly sessionFile?: string;
  readonly stateDir?: string;
  readonly agentId: string;
  readonly sessionId: string;
}): string {
  if (input.sessionFile) return path.resolve(input.sessionFile);
  const stateDir =
    process.env.OPENCLAW_STATE_DIR ??
    input.stateDir ??
    path.join(process.env.USERPROFILE ?? process.env.HOME ?? ".", ".openclaw");
  return path.join(
    stateDir,
    "agents",
    input.agentId,
    "sessions",
    `${input.sessionId}.jsonl`,
  );
}

function contextValue(
  context: Record<string, unknown>,
  key: string,
  fallback: string,
): string {
  return typeof context[key] === "string" && context[key]
    ? context[key]
    : fallback;
}

export function bindPluginRuntime(runtime: ArmRuntime): OpenClawPluginEntry {
  boundRuntime = runtime;
  return definePluginEntry(runtime);
}

let boundRuntime: ArmRuntime | undefined;

export function definePluginEntry(runtime: ArmRuntime): OpenClawPluginEntry {
  return {
    id: "arm-memory",
    name: "ARM Background Memory",
    description: "Asynchronous ARM memory integration",
    register(api) {
      OpenClawPluginConfigSchema.parse(
        api.pluginConfig === undefined ? {} : api.pluginConfig,
      );
      const pulledTurns = new Map<string, Promise<unknown>>();
      const readers = new Map<
        string,
        { readonly filename: string; readonly reader: NativeTrajectoryReader }
      >();
      const pull = (turnId: string, sessionId: string) => {
        let result = pulledTurns.get(turnId);
        if (!result) {
          result = runtime
            .pullDelta("openclaw", sessionId)
            .then((delta) =>
              delta === null ? undefined : { prependContext: delta },
            )
            .catch((cause: unknown) => {
              pulledTurns.delete(turnId);
              throw cause;
            });
          pulledTurns.set(turnId, result);
        }
        return result;
      };
      api.on("before_prompt_build", async (_event, context) => {
        const sessionId =
          typeof context.sessionId === "string"
            ? context.sessionId
            : "openclaw";
        const runId = contextValue(context, "runId", sessionId);
        const turnId = contextValue(context, "turnId", runId);
        if (pulledTurns.has(turnId)) return undefined;
        return pull(turnId, sessionId);
      });
      api.on("before_agent_start", async (_event, context) => {
        const sessionId =
          typeof context.sessionId === "string"
            ? context.sessionId
            : "openclaw";
        const runId = contextValue(context, "runId", sessionId);
        const turnId = contextValue(context, "turnId", runId);
        if (pulledTurns.has(turnId)) {
          pulledTurns.delete(turnId);
          return undefined;
        }
        return pull(turnId, sessionId);
      });
      api.on("agent_end", (_event, context) => {
        const sessionId = contextValue(context, "sessionId", "openclaw");
        const runId = contextValue(context, "runId", sessionId);
        pulledTurns.delete(contextValue(context, "turnId", runId));
        const agentId = contextValue(context, "agentId", "main");
        const filename = resolveOpenClawSessionFile({
          sessionId,
          agentId,
          ...(typeof context.sessionFile === "string"
            ? { sessionFile: context.sessionFile }
            : {}),
          ...(typeof context.stateDir === "string"
            ? { stateDir: context.stateDir }
            : {}),
        });
        let cached = readers.get(sessionId);
        if (!cached || cached.filename !== path.resolve(filename)) {
          cached = {
            filename: path.resolve(filename),
            reader: createOpenClawTrajectoryReader({
              sourceId: sessionId,
              sessionFile: filename,
            }),
          };
          readers.set(sessionId, cached);
        }
        runtime.registerReader(cached.reader);
        void runtime.notifyTrajectory(sessionId).catch(() => undefined);
      });
    },
  };
}

export const openclawPlugin: OpenClawPluginEntry = {
  id: "arm-memory",
  name: "ARM Background Memory",
  description: "Asynchronous ARM memory integration",
  register(api) {
    const runtime = api.runtime ?? boundRuntime;
    if (!runtime) throw new Error("OpenClaw ARM runtime has not been bound");
    definePluginEntry(runtime).register(api);
  },
};

export { openclawPlugin as default };
