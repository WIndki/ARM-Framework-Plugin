import type { ArmDaemonClient, HookRegistryLike } from "@windki/arm-core";
import { NotifyTrajectoryRequestSchema } from "@windki/arm-core";
import { z } from "zod";

export const ClaudeHookInputSchema = z.object({
  session_id: z.string().min(1),
  transcript_path: z.string().min(1),
  cwd: z.string().min(1),
  hook_event_name: z.string().min(1),
});

export function normalizeClaudePath(value: string): string {
  const match = value.match(/^\/([A-Za-z])\/(.*)$/u);
  if (match === null) return value;
  const drive = match[1];
  const remainder = match[2];
  if (drive === undefined || remainder === undefined) return value;
  return `${drive.toUpperCase()}:\\${remainder.replaceAll("/", "\\")}`;
}

export function registerClaudeHooks(registry: HookRegistryLike): void {
  registry.register(
    "claude:pull",
    ClaudeHookInputSchema,
    async (value, client) => ({
      delta: await client.pullDelta({
        workspaceRoot: normalizeClaudePath(value.cwd),
        sessionId: value.session_id,
        host: "claude",
      }),
    }),
  );
  const notify = async (
    value: z.infer<typeof ClaudeHookInputSchema>,
    client: ArmDaemonClient,
  ) => {
    await client.notifyTrajectory(
      NotifyTrajectoryRequestSchema.parse({
        workspaceRoot: normalizeClaudePath(value.cwd),
        filename: normalizeClaudePath(value.transcript_path),
        sourceId: value.session_id,
        host: "claude",
      }),
    );
    return { ok: true };
  };
  registry.register("claude:notify", ClaudeHookInputSchema, notify);
  registry.register("claude:PostToolUse", ClaudeHookInputSchema, notify);
  registry.register("claude:Stop", ClaudeHookInputSchema, notify);
  registry.register(
    "claude:drain",
    ClaudeHookInputSchema,
    async (value, client) => {
      await client.drain({
        workspaceRoot: normalizeClaudePath(value.cwd),
        sessionId: value.session_id,
        timeoutMs: 2000,
      });
      return { ok: true };
    },
  );
}
