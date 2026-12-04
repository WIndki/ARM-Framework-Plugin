#!/usr/bin/env node
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ArmDaemonClient,
  readBoundedJsonInput,
  resolveArmCliEntrypoint,
} from "@windki/arm-core";
import { z } from "zod";
import { ClaudeHookInputSchema, normalizeClaudePath } from "./hooks";

const event = z
  .enum(["UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"])
  .parse(process.argv[2]);
const input = ClaudeHookInputSchema.parse(
  await readBoundedJsonInput(process.stdin, 5000, 2 * 1024 * 1024),
);
const entrypoint = resolveArmCliEntrypoint(
  dirname(fileURLToPath(import.meta.url)),
);
const client = new ArmDaemonClient({ entrypoint });

if (event === "UserPromptSubmit") {
  const delta = await client.pullDelta({
    workspaceRoot: normalizeClaudePath(input.cwd),
    sessionId: input.session_id,
    host: "claude",
  });
  if (delta !== null)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: event, additionalContext: delta },
      }),
    );
} else if (event === "SessionEnd") {
  await client.drain({
    workspaceRoot: normalizeClaudePath(input.cwd),
    sessionId: input.session_id,
    timeoutMs: 2000,
  });
} else {
  await client.notifyTrajectory({
    workspaceRoot: normalizeClaudePath(input.cwd),
    filename: normalizeClaudePath(input.transcript_path),
    sourceId: input.session_id,
    host: "claude",
  });
}
