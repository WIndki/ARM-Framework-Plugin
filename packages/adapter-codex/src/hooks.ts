import {
  type ArmDaemonClient,
  hookDeltaOutput,
  type NotifyTrajectoryRequest,
  SessionIdSchema,
  TimeoutMsSchema,
} from "@windki/arm-core/daemon-client";
import { z } from "zod";
import { CodexRolloutResolver } from "./rollout-resolver";

export const CodexHookActionSchema = z.enum([
  "pull",
  "notify",
  "drain",
  "UserPromptSubmit",
  "Stop",
  "SessionEnd",
]);
type CodexHookAction = z.infer<typeof CodexHookActionSchema>;
const DEFAULT_DRAIN_TIMEOUT_MS = 2000;

export const CodexHookInputSchema = z.object({
  workspaceRoot: z.string().trim().min(1).optional(),
  cwd: z.string().trim().min(1).optional(),
  session_id: SessionIdSchema.optional(),
  sessionId: SessionIdSchema.optional(),
  "thread-id": SessionIdSchema.optional(),
  transcript_path: z.string().trim().nullish(),
  filename: z.string().trim().nullish(),
  sourceId: z.string().trim().min(1).optional(),
  timeoutMs: TimeoutMsSchema.optional(),
});

type CodexHookInput = z.infer<typeof CodexHookInputSchema>;

function resolveCodexScope(value: CodexHookInput) {
  const workspaceRoot = value.workspaceRoot ?? value.cwd;
  const sessionId = value["thread-id"] ?? value.session_id ?? value.sessionId;
  if (!workspaceRoot || !sessionId)
    throw new Error("Codex hook payload lacks cwd or session identifier");
  return { workspaceRoot, sessionId };
}

export async function buildCodexNotifyPayload(value: CodexHookInput) {
  const { workspaceRoot, sessionId } = resolveCodexScope(value);
  const filename =
    value.filename ||
    value.transcript_path ||
    (await new CodexRolloutResolver().resolve(sessionId));
  const sourceId = value.sourceId ?? sessionId;
  return {
    workspaceRoot,
    sessionId,
    filename,
    sourceId,
    host: "codex",
  } satisfies NotifyTrajectoryRequest;
}

export async function executeCodexHook(
  rawAction: CodexHookAction,
  value: CodexHookInput,
  client: ArmDaemonClient,
) {
  if (rawAction === "notify" || rawAction === "Stop") {
    await client.notifyTrajectory(await buildCodexNotifyPayload(value));
    return { ok: true } as const;
  }
  const { workspaceRoot, sessionId } = resolveCodexScope(value);
  if (rawAction === "pull" || rawAction === "UserPromptSubmit") {
    const delta = await client.pullDelta({
      workspaceRoot,
      sessionId,
      host: "codex",
    });
    return hookDeltaOutput(delta);
  }
  await client.drain({
    workspaceRoot,
    sessionId,
    timeoutMs: value.timeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS,
  });
  return { ok: true } as const;
}
