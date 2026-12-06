import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { hasErrorCode } from "@/fs/fs-utils";

function isFile(candidate: string, executable = false): boolean {
  try {
    const stats = statSync(candidate, { throwIfNoEntry: false });
    if (!stats?.isFile()) return false;
    if (executable) accessSync(candidate, constants.X_OK);
    return true;
  } catch (cause) {
    if (
      hasErrorCode(cause, "ENOTDIR") ||
      (executable &&
        (hasErrorCode(cause, "EACCES") || hasErrorCode(cause, "ENOENT")))
    )
      return false;
    throw cause;
  }
}

export function resolveArmCliEntrypoint(
  pluginRoot: string,
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const explicit = configured ?? env.ARM_CLI_ENTRYPOINT;
  if (explicit) return path.resolve(explicit);
  const sibling = path.resolve(pluginRoot, "../../cli/dist/bin.js");
  if (isFile(sibling)) return sibling;
  for (const root of [pluginRoot, process.cwd()]) {
    let directory = path.resolve(root);
    for (;;) {
      const candidate = path.join(
        directory,
        "node_modules/@windki/arm-cli/dist/bin.js",
      );
      if (isFile(candidate)) return candidate;
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }
  }
  return undefined;
}

export function resolveExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (path.isAbsolute(command)) return command;
  const windows = process.platform === "win32";
  const extensions =
    windows && !path.extname(command)
      ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];
  for (const directory of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = path.resolve(
        directory.replace(/^"|"$/gu, ""),
        command + extension,
      );
      if (isFile(candidate, !windows)) return candidate;
    }
  }
  return command;
}

export function resolveArmCommand(
  env: NodeJS.ProcessEnv = process.env,
):
  | { kind: "executable"; command: string; prefixArgs: readonly string[] }
  | { kind: "batch"; command: string; batchPath: string } {
  const windows = process.platform === "win32";
  const command = resolveExecutable(
    "arm",
    windows ? { ...env, PATHEXT: ".cmd;.exe;.bat" } : env,
  );
  if (command === "arm")
    throw new Error("Could not find the ARM CLI executable on PATH");
  if (windows && /\.(cmd|bat)$/iu.test(command))
    return {
      kind: "batch",
      command: env.ComSpec ?? env.COMSPEC ?? "cmd.exe",
      batchPath: command,
    };
  return { kind: "executable", command, prefixArgs: [] };
}

export function windowsBatchArguments(
  filename: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  const values = [filename, ...args];
  if (values.some((value) => /["\r\n]/u.test(value) || value.includes("\0"))) {
    throw new Error(
      "Windows batch command arguments cannot contain quotes or line breaks",
    );
  }
  // 通过环境变量传递参数，避免 cmd 展开路径中自带的百分号。
  const escaped = values.map((value, index) => {
    const name = `ARM_BATCH_ARGUMENT_${index}`;
    env[name] = value;
    return `"%${name}%"`;
  });
  return ["/d", "/v:off", "/s", "/c", `"${escaped.join(" ")}"`];
}
