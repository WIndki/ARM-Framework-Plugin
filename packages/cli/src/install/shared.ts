import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { promisify } from "node:util";
import {
  asRecord,
  type HostDirectoryOptions,
  type HostId as InstallHost,
  type HostScope as InstallScope,
  resolveExecutable,
  windowsBatchArguments,
  writeTextAtomic,
} from "@windki/arm-core";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

export type { InstallHost, InstallScope };

export interface CommandExecution {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type RunCommand = (
  command: string,
  args: readonly string[],
  cwd?: string,
) => Promise<CommandExecution>;

export interface InstallEnvironment extends HostDirectoryOptions {
  readonly stateRoot?: string;
  readonly runCommand?: RunCommand;
}

export interface InstallHostReport {
  readonly host: InstallHost;
  readonly status: "applied" | "removed" | "planned" | "skipped" | "failed";
  readonly targetPath: string;
  readonly detail: string;
  readonly warnings: readonly string[];
}

export function resolvePackageDir(packageName: string): string {
  return path.dirname(require.resolve(`${packageName}/package.json`));
}

export async function defaultRunCommand(
  command: string,
  args: readonly string[],
  cwd: string | undefined,
  envSource: NodeJS.ProcessEnv,
): Promise<CommandExecution> {
  const resolved = resolveExecutable(command, envSource);
  const isBatch =
    process.platform === "win32" && /\.(cmd|bat)$/iu.test(resolved);
  const env = { ...envSource };
  const executable = isBatch
    ? (env.ComSpec ?? env.COMSPEC ?? "cmd.exe")
    : resolved;
  const commandArgs = isBatch
    ? windowsBatchArguments(resolved, args, env)
    : [...args];
  try {
    const result = await execFileAsync(executable, commandArgs, {
      cwd,
      encoding: "utf8",
      env,
      windowsVerbatimArguments: isBatch,
      windowsHide: true,
    });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (cause) {
    const failure = cause as {
      code?: unknown;
      stdout?: unknown;
      stderr?: unknown;
      message?: unknown;
    };
    return {
      exitCode:
        failure.code === "ENOENT"
          ? 127
          : typeof failure.code === "number"
            ? failure.code
            : 1,
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr:
        typeof failure.stderr === "string" && failure.stderr
          ? failure.stderr
          : String(failure.message ?? cause),
    };
  }
}

export function parseJsonRecord(
  content: string | undefined,
  filename: string,
): Record<string, unknown> {
  if (content === undefined) return {};
  const record = asRecord(JSON.parse(content));
  if (!record) throw new Error(`Expected JSON object in ${filename}`);
  return record;
}

export function writeJsonFile(filename: string, value: unknown): Promise<void> {
  return writeTextAtomic(filename, `${JSON.stringify(value, null, 2)}\n`);
}
