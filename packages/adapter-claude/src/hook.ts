#!/usr/bin/env node
import { runDaemonHookProcess } from "@windki/arm-core/daemon-client";
import {
  ClaudeHookActionSchema,
  ClaudeHookInputSchema,
  executeClaudeHook,
} from "./hooks";

await runDaemonHookProcess({
  pluginRoot: import.meta.dirname,
  action: ClaudeHookActionSchema,
  input: ClaudeHookInputSchema,
  execute: executeClaudeHook,
});
