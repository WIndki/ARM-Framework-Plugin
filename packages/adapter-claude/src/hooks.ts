import {
  type ArmDaemonClient,
  hookDeltaOutput,
  SessionIdSchema,
  TimeoutMsSchema,
} from "@windki/arm-core/daemon-client";
import { z } from "zod";

export const ClaudeHookActionSchema = z.enum([
  "pull",
  "notify",
  "drain",
  "UserPromptSubmit",
  "PostToolUse",
  "Stop",
  "SessionEnd",
]);

export const ClaudeHookInputSchema = z.object({
  session_id: SessionIdSchema,
  transcript_path: z.string().trim().nullish(),
  cwd: z.string().trim().min(1),
  timeoutMs: TimeoutMsSchema.optional(),
});

export function normalizeClaudePath(value: string): string {
  if (process.platform !== "win32") return value;
  const match = value.match(/^\/([A-Za-z])\/(.*)$/u);
  if (match === null) return value;
  const drive = match[1];
  const remainder = match[2];
  if (drive === undefined || remainder === undefined) return value;
  return `${drive.toUpperCase()}:\\${remainder.replaceAll("/", "\\")}`;
}

export async function executeClaudeHook(
  action: z.infer<typeof ClaudeHookActionSchema>,
  value: z.infer<typeof ClaudeHookInputSchema>,
  client: ArmDaemonClient,
) {
  const workspaceRoot = normalizeClaudePath(
    process.env.CLAUDE_PROJECT_DIR?.trim() || value.cwd,
  );
  const sessionId = value.session_id;
  if (action === "pull" || action === "UserPromptSubmit")
    return hookDeltaOutput(
      await client.pullDelta({ workspaceRoot, sessionId, host: "claude" }),
    );
  if (action === "drain" || action === "SessionEnd") {
    await client.drain({
      workspaceRoot,
      sessionId,
      timeoutMs: value.timeoutMs ?? 2000,
    });
  } else {
    if (!value.transcript_path)
      throw new Error("Claude hook payload lacks transcript_path");
    await client.notifyTrajectory({
      workspaceRoot,
      filename: normalizeClaudePath(value.transcript_path),
      sessionId,
      sourceId: sessionId,
      host: "claude",
    });
  }
  return { ok: true } as const;
}
