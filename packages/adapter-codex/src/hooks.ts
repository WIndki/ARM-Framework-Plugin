import type { HookRegistryLike } from "@arm/core";
import { NotifyTrajectoryRequestSchema } from "@arm/core";
import { z } from "zod";
import { CodexRolloutResolver } from "./reader";

const hookInput = z.object({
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

async function notifyPayload(value: z.infer<typeof hookInput>) {
  const workspaceRoot = value.workspaceRoot ?? value.cwd;
  const sessionId = value["thread-id"] ?? value.session_id ?? value.sessionId;
  if (!workspaceRoot || !sessionId)
    throw new Error("Codex hook payload lacks cwd or session identifier");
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

export function registerCodexHooks(registry: HookRegistryLike): void {
  registry.register("codex:pull", hookInput, async (value, client) => {
    const workspaceRoot = value.workspaceRoot ?? value.cwd;
    const sessionId = value["thread-id"] ?? value.session_id ?? value.sessionId;
    if (!workspaceRoot || !sessionId)
      throw new Error("Codex hook payload lacks cwd or session_id");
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
  });
  registry.register("codex:notify", hookInput, async (value, client) => {
    await client.notifyTrajectory(await notifyPayload(value));
    return { ok: true };
  });
  registry.register("codex:drain", hookInput, async (value, client) => {
    const workspaceRoot = value.workspaceRoot ?? value.cwd;
    const sessionId = value["thread-id"] ?? value.session_id ?? value.sessionId;
    if (!workspaceRoot || !sessionId)
      throw new Error("Codex hook payload lacks cwd or session_id");
    await client.drain({
      workspaceRoot,
      sessionId,
      ...(value.timeoutMs !== undefined && { timeoutMs: value.timeoutMs }),
    });
    return { ok: true };
  });
}
