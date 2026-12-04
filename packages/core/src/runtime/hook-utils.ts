import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  type Dirent,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import type { ArmDaemonClient } from "./daemon-client";

export interface HookRegistryLike {
  register<T>(
    event: string,
    schema: z.ZodType<T>,
    handler: (
      input: T,
      client: ArmDaemonClient,
      host: string,
    ) => Promise<unknown>,
  ): void;
}

export async function readBoundedJsonInput(
  stream: Readable,
  timeoutMs = 5000,
  maxBytes = 64 * 1024,
): Promise<unknown> {
  z.number().int().positive().parse(timeoutMs);
  z.number().int().positive().parse(maxBytes);
  const read = (async () => {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const buffer = Buffer.from(chunk);
      size += buffer.length;
      if (size > maxBytes)
        throw new RangeError(
          `Hook input exceeds ${maxBytes / 1024} KiB byte limit`,
        );
      chunks.push(buffer);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  })();
  void read.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Timed out reading hook stdin"));
          stream.destroy();
        }, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function executableFile(candidate: string): boolean {
  try {
    accessSync(candidate);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function directoryExists(candidate: string): boolean {
  try {
    return statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

function jsBinaryTarget(candidate: string): string | undefined {
  if (!executableFile(candidate)) return undefined;
  try {
    const target = realpathSync(candidate);
    return /\.(?:mjs|cjs|js)$/iu.test(target) && executableFile(target)
      ? target
      : undefined;
  } catch {
    return undefined;
  }
}

function cliBinFromNodeModules(baseDir: string): string {
  return path.join(
    baseDir,
    "node_modules",
    "@windki",
    "arm-cli",
    "dist",
    "bin.js",
  );
}

const SHIM_PATTERN =
  /(["'])([^"'`\r\n]*@windki[/\\]arm-cli[/\\]dist[/\\]bin\.js)\1|([^\s"'`<>|;&]+@windki[/\\]arm-cli[/\\]dist[/\\]bin\.js)/giu;
const SHIM_BASE_PATTERN =
  /%~dp0(?:[/\\])?|%dp0%(?:[/\\])?|\$\{basedir\}(?:[/\\])?|\$basedir(?:[/\\])?/giu;

function parseShimEntrypoint(shimPath: string): string | undefined {
  if (!executableFile(shimPath)) return undefined;
  try {
    if (statSync(shimPath).size > 8192) return undefined;
    const content = readFileSync(shimPath, "utf8");
    const shimDir = path.dirname(shimPath);
    for (const match of content.matchAll(SHIM_PATTERN)) {
      const rawToken = match[2] ?? match[3];
      if (!rawToken) continue;
      const expanded = rawToken.replace(
        SHIM_BASE_PATTERN,
        `${shimDir}${path.sep}`,
      );
      const normalized = expanded.replaceAll(/[\\/]/gu, path.sep);
      const resolved = path.resolve(shimDir, normalized);
      if (executableFile(resolved)) return resolved;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function scanGlobalRoot(rootDir: string): string | undefined {
  const direct = [
    path.join(rootDir, "@windki", "arm-cli", "dist", "bin.js"),
    cliBinFromNodeModules(rootDir),
  ];
  for (const candidate of direct) {
    if (executableFile(candidate)) return candidate;
  }
  let entries: Dirent[];
  try {
    entries = readdirSync(rootDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  // pnpm v10/v11 将全局包放在带哈希的子目录内，按修改时间优先选择最新版本。
  const matched: Array<{ path: string; mtimeMs: number }> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const candidate = cliBinFromNodeModules(path.join(rootDir, entry.name));
    if (!executableFile(candidate)) continue;
    try {
      matched.push({ path: candidate, mtimeMs: statSync(candidate).mtimeMs });
    } catch {
      // 忽略并发清理导致的失效候选。
    }
  }
  matched.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return matched[0]?.path;
}

function scanPnpmHome(pnpmHome: string): string | undefined {
  const legacy = cliBinFromNodeModules(path.join(pnpmHome, "global", "5"));
  if (executableFile(legacy)) return legacy;
  const globalDir = path.join(pnpmHome, "global");
  let entries: Dirent[];
  try {
    entries = readdirSync(globalDir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const versionRank = (name: string): number => {
    const parsed = /^v(\d+)$/iu.exec(name);
    return parsed?.[1] ? Number(parsed[1]) : -1;
  };
  const subdirs = entries
    .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
    .sort((left, right) => versionRank(right.name) - versionRank(left.name));
  for (const entry of subdirs) {
    const found = scanGlobalRoot(path.join(globalDir, entry.name));
    if (found) return found;
  }
  return undefined;
}

function probeGlobalRoot(manager: "pnpm" | "npm"): string | undefined {
  try {
    const output =
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/c", `${manager} root -g`], {
            encoding: "utf8",
            windowsHide: true,
          })
        : execFileSync(manager, ["root", "-g"], { encoding: "utf8" });
    const lines = output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.length > 0 && !/^(?:\[?WARN\]?|npm\s+warn)\b/iu.test(line),
      );
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const candidate = lines[index];
      if (candidate && directoryExists(candidate)) return candidate;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function resolveArmCliEntrypoint(
  pluginRoot: string,
  configured?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = configured ?? env.ARM_CLI_ENTRYPOINT;
  if (explicit) return path.resolve(explicit);
  const monorepo = path.resolve(pluginRoot, "../../cli/dist/bin.js");
  if (executableFile(monorepo)) return monorepo;

  const candidates: string[] = [];
  let cursor = path.resolve(pluginRoot);
  for (;;) {
    candidates.push(cliBinFromNodeModules(cursor));
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  candidates.push(cliBinFromNodeModules(process.cwd()));
  for (const candidate of candidates) {
    if (executableFile(candidate)) return candidate;
  }

  const seenDirs = new Set<string>();
  const pathDirs = (env.PATH ?? env.Path ?? "").split(path.delimiter);
  for (const directory of pathDirs) {
    if (!directory) continue;
    const normalizedDir = path.resolve(directory);
    if (seenDirs.has(normalizedDir)) continue;
    seenDirs.add(normalizedDir);
    const fromPath = [
      cliBinFromNodeModules(normalizedDir),
      cliBinFromNodeModules(path.resolve(normalizedDir, "..")),
    ];
    for (const candidate of fromPath) {
      if (executableFile(candidate)) return candidate;
    }
    const shims = [
      parseShimEntrypoint(path.join(normalizedDir, "arm.cmd")),
      parseShimEntrypoint(path.join(normalizedDir, "arm.ps1")),
      jsBinaryTarget(path.join(normalizedDir, "arm")),
      parseShimEntrypoint(path.join(normalizedDir, "arm")),
    ];
    for (const candidate of shims) {
      if (candidate) return candidate;
    }
  }

  const homeDir = env.HOME || env.USERPROFILE || os.homedir();
  const appData = env.APPDATA || path.join(homeDir, "AppData", "Roaming");
  const localAppData =
    env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
  const npmGlobals = [
    cliBinFromNodeModules(path.join(appData, "npm")),
    cliBinFromNodeModules(path.join(homeDir, ".npm-global", "lib")),
  ];
  for (const candidate of npmGlobals) {
    if (executableFile(candidate)) return candidate;
  }

  const pnpmHomes = [
    env.PNPM_HOME,
    path.join(localAppData, "pnpm"),
    path.join(homeDir, ".local", "share", "pnpm"),
    path.join(homeDir, "Library", "pnpm"),
  ];
  const seenPnpm = new Set<string>();
  for (const pnpmHome of pnpmHomes) {
    if (!pnpmHome) continue;
    const resolvedPnpm = path.resolve(pnpmHome);
    if (seenPnpm.has(resolvedPnpm)) continue;
    seenPnpm.add(resolvedPnpm);
    const found = scanPnpmHome(resolvedPnpm);
    if (found) return found;
  }

  for (const manager of ["pnpm", "npm"] as const) {
    const globalRoot = probeGlobalRoot(manager);
    if (!globalRoot) continue;
    const found = scanGlobalRoot(globalRoot);
    if (found) return found;
  }
  throw new Error("Could not resolve the arm CLI entrypoint");
}
