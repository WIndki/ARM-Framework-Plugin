#!/usr/bin/env node
import { runDaemonHookProcess } from "@windki/arm-core/daemon-client";
import {
  CodexHookActionSchema,
  CodexHookInputSchema,
  executeCodexHook,
} from "./hooks";

await runDaemonHookProcess({
  pluginRoot: import.meta.dirname,
  action: CodexHookActionSchema,
  input: CodexHookInputSchema,
  execute: executeCodexHook,
});
