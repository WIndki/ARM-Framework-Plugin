#!/usr/bin/env node
import { formatCliError } from "./format";
import { runCli } from "./index";

try {
  process.exitCode = await runCli(process.argv.slice(2), {
    entrypoint: import.meta.filename,
  });
} catch (cause) {
  process.stderr.write(`Error: ${formatCliError(cause)}\n`);
  process.exitCode = 1;
}
