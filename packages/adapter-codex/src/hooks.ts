import type { ArmDaemonClient, HookRegistryLike } from "@windki/arm-core";
import { NotifyTrajectoryRequestSchema } from "@windki/arm-core";
import { z } from "zod";
import { CodexRolloutResolver } from "./reader";

export const CodexHookActionSchema = z.enum([
  "pull",
  "notify",
  "drain",
  "UserPromptSubmit",
  "Stop",
  "SessionEnd",
]);
export type CodexHookAction = z.infer<typeof CodexHookActionSchema>;

export const CodexHookInputSchema = z.object({
  workspaceRoot: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  session_id: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  "thread-id": z.string().min(1).optional(),
  transcript_path: z.string().min(1).optional(),
  filename: z.string().min(1).optional(),
  sourceId: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export type CodexHookInput = z.infer<typeof CodexHookInputSchema>;

export function resolveCodexScope(value: CodexHookInput) {
  const workspaceRoot = value.workspaceRoot ?? value.cwd;
  const sessionId = value["thread-id"] ?? value.session_id ?? value.sessionId;
  if (!workspaceRoot || !sessionId)
    throw new Error("Codex hook payload lacks cwd or session identifier");
  return { workspaceRoot, sessionId };
}

export async function buildCodexNotifyPayload(value: CodexHookInput) {
  const { workspaceRoot, sessionId } = resolveCodexScope(value);
  const filename =
    value.filename ??
    value.transcript_path ??
    (await new CodexRolloutResolver().resolve(sessionId));
  const sourceId = value.sourceId ?? sessionId;
  return NotifyTrajectoryRequestSchema.parse({
    workspaceRoot,
    filename,
    sourceId,
    host: "codex",
    readerOptions: { sessionId },
  });
}

export async function executeCodexHook(
  rawAction: CodexHookAction,
  value: CodexHookInput,
  client: ArmDaemonClient,
  defaultDrainTimeoutMs?: number,
): Promise<Record<string, unknown>> {
  const action =
    rawAction === "UserPromptSubmit"
      ? "pull"
      : rawAction === "Stop"
        ? "notify"
        : rawAction === "SessionEnd"
          ? "drain"
          : rawAction;
  const { workspaceRoot, sessionId } = resolveCodexScope(value);
  if (action === "pull") {
    const delta = await client.pullDelta({
      workspaceRoot,
      sessionId,
      host: "codex",
    });
    return delta === null
      ? {}
      : {
          hookSpecificOutput: {
            hookEventName: "UserPromptSubmit",
            additionalContext: delta,
          },
        };
  }
  if (action === "drain") {
    const timeoutMs = value.timeoutMs ?? defaultDrainTimeoutMs;
    await client.drain({
      workspaceRoot,
      sessionId,
      ...(timeoutMs !== undefined && { timeoutMs }),
    });
    return { ok: true };
  }
  await client.notifyTrajectory(await buildCodexNotifyPayload(value));
  return { ok: true };
}

export function registerCodexHooks(registry: HookRegistryLike): void {
  registry.register("codex:pull", CodexHookInputSchema, (value, client) =>
    executeCodexHook("pull", value, client),
  );
  registry.register("codex:notify", CodexHookInputSchema, (value, client) =>
    executeCodexHook("notify", value, client),
  );
  registry.register("codex:drain", CodexHookInputSchema, (value, client) =>
    executeCodexHook("drain", value, client),
  );
}
