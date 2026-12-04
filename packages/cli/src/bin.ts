#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { runCli } from "./index";

try {
  process.exitCode = await runCli(process.argv.slice(2), {
    entrypoint: fileURLToPath(import.meta.url),
  });
} catch (cause) {
  process.stderr.write(
    `${cause instanceof Error ? cause.message : String(cause)}\n`,
  );
  process.exitCode = 1;
}
