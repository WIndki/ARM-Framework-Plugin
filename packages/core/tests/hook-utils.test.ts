import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it } from "vitest";
import {
  resolveArmCliEntrypoint,
  resolveArmCommand,
  resolveExecutable,
} from "@/runtime/arm-command";
import { readBoundedJsonInput } from "@/runtime/hook-utils";
import { createTempWorkspace } from "@/testing";

it("times out on an open stdin stream without an unhandled rejection", async () => {
  const stdin = new PassThrough();
  const unhandled: unknown[] = [];
  const onUnhandled = (cause: unknown) => unhandled.push(cause);
  process.on("unhandledRejection", onUnhandled);
  try {
    stdin.write('{"partial":');
    await expect(readBoundedJsonInput(stdin, 25)).rejects.toThrow(
      "Timed out reading hook stdin",
    );
    await nextTurn();
    expect(stdin.destroyed).toBe(true);
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
    stdin.destroy();
  }
});

it("resolves configured, environment, sibling and ancestor CLI entrypoints", async () => {
  const workspace = await createTempWorkspace();
  try {
    const root = workspace.workspaceRoot;
    const plugin = path.join(root, "packages", "adapter-codex", "dist");
    const sibling = path.join(root, "packages", "cli", "dist", "bin.js");
    const ancestor = path.join(
      root,
      "node_modules",
      "@windki",
      "arm-cli",
      "dist",
      "bin.js",
    );
    const env = { ARM_CLI_ENTRYPOINT: "environment.js" };
    expect(resolveArmCliEntrypoint(plugin, "configured.js", env)).toBe(
      path.resolve("configured.js"),
    );
    expect(resolveArmCliEntrypoint(plugin, undefined, env)).toBe(
      path.resolve("environment.js"),
    );
    await mkdir(path.dirname(ancestor), { recursive: true });
    await writeFile(ancestor, "export {};\n");
    expect(resolveArmCliEntrypoint(plugin, undefined, {})).toBe(ancestor);
    await mkdir(path.dirname(sibling), { recursive: true });
    await writeFile(sibling, "export {};\n");
    expect(resolveArmCliEntrypoint(plugin, undefined, {})).toBe(sibling);
  } finally {
    await workspace.cleanup();
  }
});

it("finds an arm launcher on PATH and ignores directories", async () => {
  const workspace = await createTempWorkspace();
  try {
    const root = workspace.workspaceRoot;
    const windows = process.platform === "win32";
    const name = windows ? "arm.cmd" : "arm";
    const bin = path.join(root, "bin with spaces");
    const executable = path.join(bin, name);
    await mkdir(path.join(root, name));
    await mkdir(bin);
    await writeFile(
      executable,
      windows ? "@exit /b 0\r\n" : "#!/bin/sh\nexit 0\n",
    );
    if (!windows) await chmod(executable, 0o755);
    const env = {
      PATH: [root, bin].join(path.delimiter),
      ComSpec: "cmd.exe",
      PATHEXT: ".cmd;.exe",
    };
    expect(resolveExecutable("arm", env)).toBe(executable);
    expect(resolveArmCommand(env)).toEqual(
      windows
        ? {
            kind: "batch",
            command: "cmd.exe",
            batchPath: executable,
          }
        : { kind: "executable", command: executable, prefixArgs: [] },
    );
    if (windows) {
      const binary = path.join(root, "arm.exe");
      await writeFile(binary, "");
      expect(resolveArmCommand(env)).toEqual({
        kind: "executable",
        command: binary,
        prefixArgs: [],
      });
    }
    expect(() => resolveArmCommand({ PATH: "" })).toThrow(
      /executable on PATH/u,
    );
  } finally {
    await workspace.cleanup();
  }
});
