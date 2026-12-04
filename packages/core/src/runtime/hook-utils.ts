import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { accessSync, realpathSync, statSync } from "node:fs";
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

function probeGlobalRoot(manager: "pnpm" | "npm"): string | undefined {
  try {
    const output = (
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/c", `${manager} root -g`], {
            encoding: "utf8",
            windowsHide: true,
          })
        : execFileSync(manager, ["root", "-g"], { encoding: "utf8" })
    ).trim();
    return output || undefined;
  } catch {
    return undefined;
  }
}

export function resolveArmCliEntrypoint(
  pluginRoot: string,
  configured = process.env.ARM_CLI_ENTRYPOINT,
): string {
  if (configured) return path.resolve(configured);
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
  candidates.push(
    cliBinFromNodeModules(process.cwd()),
    path.join(
      os.homedir(),
      "AppData",
      "Roaming",
      "npm",
      "node_modules",
      "@windki",
      "arm-cli",
      "dist",
      "bin.js",
    ),
    path.join(
      os.homedir(),
      ".npm-global",
      "lib",
      "node_modules",
      "@windki",
      "arm-cli",
      "dist",
      "bin.js",
    ),
    path.join(
      process.env.PNPM_HOME ?? os.homedir(),
      "global",
      "5",
      "node_modules",
      "@windki",
      "arm-cli",
      "dist",
      "bin.js",
    ),
  );
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!directory) continue;
    candidates.push(cliBinFromNodeModules(directory));
    candidates.push(cliBinFromNodeModules(path.resolve(directory, "..")));
    if (process.platform !== "win32") {
      // 仅接受真实指向 JS 入口的符号链接，禁止将 shell 包装脚本传给 node。
      const target = jsBinaryTarget(path.join(directory, "arm"));
      if (target) candidates.push(target);
    }
  }
  for (const candidate of candidates) {
    if (executableFile(candidate)) return candidate;
  }
  for (const manager of ["pnpm", "npm"] as const) {
    const globalRoot = probeGlobalRoot(manager);
    if (!globalRoot) continue;
    const globalEntrypoint = path.join(
      globalRoot,
      "@windki",
      "arm-cli",
      "dist",
      "bin.js",
    );
    if (executableFile(globalEntrypoint)) return globalEntrypoint;
  }
  throw new Error("Could not resolve the arm CLI entrypoint");
}
