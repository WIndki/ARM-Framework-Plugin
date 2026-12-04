import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { accessSync, statSync } from "node:fs";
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

export function resolveArmCliEntrypoint(
  pluginRoot: string,
  configured = process.env.ARM_CLI_ENTRYPOINT,
): string {
  if (configured) return path.resolve(configured);
  const monorepo = path.resolve(pluginRoot, "../../cli/dist/bin.js");
  if (executableFile(monorepo)) return monorepo;
  const candidates = [
    path.join(process.cwd(), "node_modules", "@arm", "cli", "dist", "bin.js"),
    path.join(
      os.homedir(),
      "AppData",
      "Roaming",
      "npm",
      "node_modules",
      "@arm",
      "cli",
      "dist",
      "bin.js",
    ),
    path.join(
      os.homedir(),
      ".npm-global",
      "lib",
      "node_modules",
      "@arm",
      "cli",
      "dist",
      "bin.js",
    ),
    path.join(
      process.env.PNPM_HOME ?? os.homedir(),
      "global",
      "5",
      "node_modules",
      "@arm",
      "cli",
      "dist",
      "bin.js",
    ),
  ];
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    candidates.push(
      path.join(directory, "node_modules", "@arm", "cli", "dist", "bin.js"),
    );
    candidates.push(
      path.resolve(
        directory,
        "..",
        "node_modules",
        "@arm",
        "cli",
        "dist",
        "bin.js",
      ),
    );
    if (process.platform !== "win32")
      candidates.push(path.join(directory, "arm"));
  }
  for (const candidate of candidates)
    if (executableFile(candidate)) return candidate;
  try {
    const globalRoot = (
      process.platform === "win32"
        ? execFileSync("cmd.exe", ["/d", "/c", "npm.cmd root -g"], {
            encoding: "utf8",
            windowsHide: true,
          })
        : execFileSync("npm", ["root", "-g"], { encoding: "utf8" })
    ).trim();
    const globalEntrypoint = path.join(
      globalRoot,
      "@arm",
      "cli",
      "dist",
      "bin.js",
    );
    if (executableFile(globalEntrypoint)) return globalEntrypoint;
  } catch {
    // npm 查询失败统一报告入口无法定位。
  }
  throw new Error("Could not resolve the arm CLI entrypoint");
}
