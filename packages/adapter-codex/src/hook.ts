#!/usr/bin/env node
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ArmDaemonClient,
  readBoundedJsonInput,
  resolveArmCliEntrypoint,
} from "@windki/arm-core";
import { z } from "zod";
import {
  CodexHookActionSchema,
  CodexHookInputSchema,
  executeCodexHook,
} from "./hooks";

try {
  const action = CodexHookActionSchema.parse(process.argv[2]);
  const rawInput =
    (action === "notify" || action === "Stop") && process.argv[3] !== undefined
      ? (JSON.parse(
          z
            .string()
            .max(2 * 1024 * 1024)
            .parse(process.argv[3]),
        ) as unknown)
      : await readBoundedJsonInput(process.stdin, 5000, 2 * 1024 * 1024);
  const input = CodexHookInputSchema.parse(rawInput);
  const entrypoint = resolveArmCliEntrypoint(
    dirname(fileURLToPath(import.meta.url)),
  );
  const client = new ArmDaemonClient({ entrypoint });
  const result = await executeCodexHook(action, input, client, 2000);
  if (
    (action === "pull" || action === "UserPromptSubmit") &&
    "hookSpecificOutput" in result
  ) {
    process.stdout.write(JSON.stringify(result));
  }
} catch (cause) {
  process.stderr.write(
    `${cause instanceof Error ? cause.message : String(cause)}\n`,
  );
  process.exitCode = 1;
}
