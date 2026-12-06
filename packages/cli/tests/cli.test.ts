import { Buffer } from "node:buffer";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { zstdCompressSync } from "node:zlib";
import { ArmDaemonClient } from "@windki/arm-core";
import { readBoundedJsonInput } from "@windki/arm-core/daemon-client";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  createDefaultHookRegistry,
  formatCliError,
  HookRegistry,
  runCli,
} from "@/index";

const bin = path.resolve(import.meta.dirname, "../dist/bin.js");
const exec = promisify(execFile);

it("prints readable status, verification, drain and masked configuration in a terminal", async () => {
  const workspace = await createTempWorkspace();
  const cwd = workspace.workspaceRoot;
  const output: string[] = [];
  const progress: string[] = [];
  const invoke = (...args: string[]) =>
    runCli(args, {
      cwd,
      stateRoot: path.join(cwd, "state"),
      interactive: true,
      write: (line) => output.push(line),
      stderr: (line) => progress.push(line),
    });
  try {
    expect(await invoke("status")).toBe(0);
    expect(output.at(-1)).toContain("Daemon: not running");
    expect(output.at(-1)).toContain("Memory: enabled (version 0)");
    expect(output.at(-1)).toContain(`Workspace: ${cwd}`);
    expect(output.at(-1)).toContain("Scope: workspace");
    expect(output.at(-1)).toContain("Pending trajectories: 0 (lag 0 units)");
    expect(output.at(-1)).toContain("Last batch: none");
    expect(output.at(-1)).toContain("Diagnostics:");
    expect(await invoke("status", "--json")).toBe(0);
    expect(JSON.parse(output.at(-1) ?? "")).toMatchObject({
      committedVersion: 0,
      busy: false,
    });

    expect(await invoke("verify")).toBe(1);
    expect(output.at(-1)).toMatch(
      /^✗ Memory vault verification failed \(1 error\)\n +\[UNINITIALIZED_WORKSPACE\]/u,
    );
    await workspace.vault.initialize();
    expect(await invoke("verify")).toBe(0);
    expect(output.at(-1)).toBe("✓ Memory vault verified");

    expect(await invoke("drain")).toBe(0);
    expect(progress).toEqual(["Draining background memorizer..."]);
    expect(output.at(-1)).toBe("✓ Background memorizer drained");

    expect(await invoke("config", "set", "apiKey", "config-test-value")).toBe(
      0,
    );
    expect(output.at(-1)).toBe("✓ Updated apiKey");
    expect(await invoke("config", "show")).toBe(0);
    expect(output.at(-1)).toContain("apiKey: ***");
    expect(output.at(-1)).not.toContain("config-test-value");
    expect(await invoke("config", "get", "apiKey")).toBe(0);
    expect(output.at(-1)).toBe("apiKey: ***");
    expect(await invoke("config", "unset", "apiKey")).toBe(0);
    expect(output.at(-1)).toBe("✓ Removed apiKey");
  } finally {
    await workspace.cleanup();
  }
});

it("formats validation errors with paths and messages", () => {
  const result = z
    .object({ port: z.number(), session: z.object({ id: z.string() }) })
    .safeParse({ port: "8080", session: {} });
  if (result.success) throw new Error("Expected validation to fail");
  expect(formatCliError(result.error)).toBe(
    result.error.issues
      .map(({ path, message }) => `${path.join(".")}: ${message}`)
      .join("; "),
  );
  expect(formatCliError(new Error("Could not read config"))).toBe(
    "Could not read config",
  );
});

it("keeps hook output as JSON in a terminal", async () => {
  const hooks = new HookRegistry();
  const schema = z.object({ message: z.string() });
  hooks.register("claude:example", schema, async (input) => input);
  const output: string[] = [];
  expect(
    await runCli(["hook", "claude", "example", '{"message":"context"}'], {
      hooks,
      interactive: true,
      write: (line) => output.push(line),
    }),
  ).toBe(0);
  expect(output).toEqual([JSON.stringify({ message: "context" }, null, 2)]);
});

it("reports daemon startup, shutdown and absence in a terminal", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "state");
  const client = new ArmDaemonClient({ stateRoot });
  const output: string[] = [];
  const invoke = (action: string) =>
    runCli(["daemon", action], {
      stateRoot,
      entrypoint: bin,
      interactive: true,
      write: (line) => output.push(line),
    });
  try {
    expect(await invoke("status")).toBe(0);
    expect(output.at(-1)).toBe("ARM daemon is not running");
    expect(await invoke("start")).toBe(0);
    expect(output.at(-1)).toMatch(
      /^✓ ARM daemon running \(pid \d+, port \d+\)$/u,
    );
    expect(await invoke("stop")).toBe(0);
    expect(output.at(-1)).toBe("✓ ARM daemon stopped");
  } finally {
    for (let attempt = 0; attempt < 40 && (await client.status()); attempt++) {
      await client.stop();
      await delay(50);
    }
    await workspace.cleanup();
  }
}, 30_000);

it.each([
  {
    args: ["daemon", "unsupported"],
    message: "Usage: arm daemon [start|serve|stop|status]",
  },
  {
    args: ["hook", "codex"],
    message: "Usage: arm hook <host> <pull|notify|drain>",
  },
  {
    args: ["hook", "badhost", "pull"],
    message:
      "Usage: arm hook <host> <pull|notify|drain> (hosts: dsh, codex, claude, openclaw, hermes).",
  },
  {
    args: ["ui", "--port", "abc"],
    message: "--port must be a whole number from 0 to 65535.",
  },
  {
    args: ["drain", "--timeout", "abc"],
    message:
      "--timeout must be a positive whole number of milliseconds within the supported range.",
  },
  {
    args: ["status", "--session", "bad/id"],
    message:
      "--session must contain only letters (A-Z, a-z), digits, underscores, or hyphens.",
  },
  {
    args: ["install", "invalid"],
    message: "Usage: arm install <dsh|codex|claude|openclaw|hermes|all>",
  },
  {
    args: ["uninstall", "codex", "--scope", "invalid"],
    message: "--scope must be one of user, workspace.",
  },
  {
    args: ["config", "unknown"],
    message: "Usage: arm config [show|get <key>|set <key> <value>|unset <key>]",
  },
  {
    args: ["config", "set"],
    message:
      "Usage: arm config set <key> <value> (use a supported configuration key).",
  },
  { args: ["config", "show", "extra"], message: "Usage: arm config show" },
  {
    args: ["config", "get"],
    message: "Usage: arm config get <key> (use a supported configuration key).",
  },
  {
    args: ["config", "unset", "apiKey", "extra"],
    message:
      "Usage: arm config unset <key> (use a supported configuration key).",
  },
])(
  "reports readable errors for $args",
  async ({ args, message }) => {
    await expect(
      exec(process.execPath, [bin, ...args, "--json"], { windowsHide: true }),
    ).rejects.toMatchObject({
      code: 1,
      stdout: "",
      stderr: `Error: ${message}\n`,
    });
  },
  15_000,
);

it("reports an invalid apiKeyEnv value without exposing its regex", async () => {
  const workspace = await createTempWorkspace();
  try {
    await expect(
      exec(process.execPath, [bin, "config", "set", "apiKeyEnv", "bad key"], {
        cwd: workspace.workspaceRoot,
        env: { ...process.env, ARM_STATE_DIR: workspace.workspaceRoot },
        windowsHide: true,
      }),
    ).rejects.toMatchObject({
      code: 1,
      stdout: "",
      stderr:
        "Error: Invalid apiKeyEnv: expected an environment variable name (letters, digits, and underscores, starting with a letter or underscore).\n",
    });
  } finally {
    await workspace.cleanup();
  }
}, 15_000);

it("runs the built CLI and masks configuration credentials", async () => {
  const workspace = await createTempWorkspace();
  try {
    const invoke = (...args: string[]) =>
      exec(process.execPath, [bin, ...args], {
        cwd: workspace.workspaceRoot,
        env: {
          ...process.env,
          ARM_STATE_DIR: path.join(workspace.workspaceRoot, "global"),
        },
        windowsHide: true,
      });
    expect(
      (await readFile(bin, "utf8")).startsWith("#!/usr/bin/env node"),
    ).toBe(true);
    const help = (await invoke("--help")).stdout;
    expect(help).toContain("Usage: arm");
    expect(help).toContain("ui [--port <n>] [--workspace <dir>]");
    expect((await invoke("--version")).stdout.trim()).toBe("0.1.1");
    expect(JSON.parse((await invoke("status")).stdout)).toMatchObject({
      committedVersion: 0,
      busy: false,
    });
    await expect(stat(workspace.vault.memoryDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(invoke("verify")).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining("UNINITIALIZED_WORKSPACE"),
    });
    expect(JSON.parse((await invoke("drain")).stdout)).toEqual({ ok: true });
    await expect(stat(workspace.vault.memoryDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(path.join(workspace.vault.memoryDirectory, ".state")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    const keyResult = await invoke("config", "set", "apiKey", "test-only-key");
    expect(JSON.parse(keyResult.stdout)).toEqual({
      key: "apiKey",
      value: "***",
    });
    expect(JSON.parse((await invoke("config", "get", "apiKey")).stdout)).toBe(
      "***",
    );
    expect((await invoke("config", "show")).stdout).not.toContain(
      "test-only-key",
    );
    expect(
      JSON.parse((await invoke("config", "unset", "apiKey")).stdout),
    ).toEqual({ key: "apiKey", removed: true });
    expect(
      JSON.parse((await invoke("config", "get", "apiKey")).stdout),
    ).toBeNull();
    await expect(stat(workspace.vault.memoryDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      stat(path.join(workspace.vault.memoryDirectory, ".state")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await mkdir(workspace.vault.memoryDirectory, { recursive: true });
    const setResult = await invoke("config", "set", "maxDeltaChars", "123");
    expect(JSON.parse(setResult.stdout)).toEqual({
      key: "maxDeltaChars",
      value: 123,
    });
    await invoke("config", "set", "maxDeltaChars", "456", "--workspace", ".");
    const unsetWorkspace = () =>
      invoke("config", "unset", "maxDeltaChars", "--workspace", ".");
    const getEffective = async () =>
      JSON.parse((await invoke("config", "get", "maxDeltaChars")).stdout);
    expect(await getEffective()).toBe(456);
    expect(JSON.parse((await unsetWorkspace()).stdout)).toEqual({
      key: "maxDeltaChars",
      removed: true,
    });
    expect(await getEffective()).toBe(123);
    expect(JSON.parse((await unsetWorkspace()).stdout)).toEqual({
      key: "maxDeltaChars",
      removed: false,
    });
    await expect(invoke("config", "unset", "unknownKey")).rejects.toMatchObject(
      { code: 1 },
    );
    await writeFile(
      workspace.vault.activeFilename,
      "---\nversion: 0\nstatus: active\ntrajectory: transcript.jsonl\n---\n\n## Semantic\n",
    );
    await expect(invoke("verify")).rejects.toMatchObject({
      code: 1,
      stdout: expect.stringContaining("MALFORMED_SECTION_STRUCTURE"),
    });
  } finally {
    await workspace.cleanup();
  }
}, 45_000);

it("dispatches registered hooks, rejects invalid events and bounds stdin", async () => {
  const hooks = new HookRegistry();
  expect(createDefaultHookRegistry()).toBeInstanceOf(HookRegistry);
  const client = new ArmDaemonClient();
  const schema = z.object({ value: z.number() });
  const handler = async (
    input: z.infer<typeof schema>,
    _client: ArmDaemonClient,
    host: string,
  ) => ({ host, value: input.value });
  hooks.register("test:example", schema, handler);
  expect(() => hooks.register("test:example", schema, handler)).toThrow(
    "Duplicate hook event",
  );
  await expect(
    hooks.run("other", "example", { value: 1 }, client),
  ).rejects.toThrow("Unknown hook event");
  await expect(
    hooks.run("test", "example", { value: 1 }, client),
  ).resolves.toEqual({ host: "test", value: 1 });
  const atLimit = Buffer.from(JSON.stringify("x".repeat(2 * 1024 * 1024 - 2)));
  await expect(
    readBoundedJsonInput(Readable.from([atLimit])),
  ).resolves.toHaveLength(2 * 1024 * 1024 - 2);
  await expect(
    readBoundedJsonInput(Readable.from([atLimit, Buffer.from(" ")])),
  ).rejects.toThrow("2048 KiB");
  const stream = new PassThrough();
  await expect(readBoundedJsonInput(stream, 15)).rejects.toThrow(
    "Timed out reading hook stdin",
  );
  expect(stream.destroyed).toBe(true);
});

it.each([false, true])("prints the bound WebUI URL (json=%s)", async (json) => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "ui-state");
  const child = spawn(
    process.execPath,
    [
      bin,
      "ui",
      "--port",
      "0",
      "--workspace",
      workspace.workspaceRoot,
      ...(json ? ["--json"] : []),
    ],
    {
      cwd: workspace.workspaceRoot,
      env: { ...process.env, ARM_STATE_DIR: stateRoot },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  try {
    const [chunk] = await once(child.stdout, "data");
    const output = String(chunk).trim();
    const url = json
      ? z.object({ url: z.string() }).parse(JSON.parse(output)).url
      : output;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect((await fetch(url)).status).toBe(200);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    if (child.exitCode === null && child.signalCode === null)
      await once(child, "close");
    await workspace.cleanup();
  }
});

it("returns a single JSON report when install stdout is piped", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot: cwd } = workspace;
  try {
    const { stdout, stderr } = await exec(
      process.execPath,
      [bin, "install", "claude", "--scope=workspace"],
      {
        cwd,
        env: {
          ...process.env,
          ARM_STATE_DIR: path.join(cwd, "state"),
          OPENAI_API_KEY: "",
        },
        timeout: 10_000,
        windowsHide: true,
      },
    );
    expect(JSON.parse(stdout)).toMatchObject({
      needsConfig: true,
      results: [{ host: "claude", status: "applied" }],
    });
    expect(stderr).not.toContain("http://127.0.0.1:");
  } finally {
    await workspace.cleanup();
  }
});

it("serves install WebUI on an available port when the default port is occupied", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot: cwd } = workspace;
  const occupied = createServer();
  const stdout: string[] = [];
  const stderr: string[] = [];
  let resolveServed: (status: number) => void = () => undefined;
  let rejectServed: (cause: unknown) => void = () => undefined;
  const served = new Promise<number>((resolve, reject) => {
    resolveServed = resolve;
    rejectServed = reject;
  });
  try {
    occupied.listen(4318, "127.0.0.1");
    await once(occupied, "listening");
    expect(
      await runCli(["install", "claude", "--scope=workspace"], {
        cwd,
        stateRoot: path.join(cwd, "state"),
        installEnv: { env: {} },
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
        openUrl: async (url) => {
          try {
            resolveServed((await fetch(url)).status);
          } catch (cause) {
            rejectServed(cause);
          } finally {
            process.emit("SIGTERM");
          }
        },
      }),
    ).toBe(0);
    expect(stdout.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ needsConfig: true }),
    ]);
    expect(stderr).toEqual([
      expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+$/u),
    ]);
    expect(stderr[0]).not.toBe("http://127.0.0.1:4318");
    await expect(served).resolves.toBe(200);
  } finally {
    if (occupied.listening) {
      occupied.close();
      await once(occupied, "close");
    }
    await workspace.cleanup();
  }
}, 15_000);

it("runs daemon commands, host hooks and drain through the built executable", async () => {
  const workspace = await createTempWorkspace();
  const workspaceRoot = workspace.workspaceRoot;
  const stateRoot = path.join(workspaceRoot, "global");
  const env = { ...process.env, ARM_STATE_DIR: stateRoot };
  const invoke = (...args: string[]) =>
    exec(process.execPath, [bin, ...args], {
      env,
      cwd: workspaceRoot,
      windowsHide: true,
    });
  const client = new ArmDaemonClient({ stateRoot });
  async function hook(event: string, payload: unknown) {
    const child = spawn(process.execPath, [bin, "hook", "claude", event], {
      env,
      cwd: workspaceRoot,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const output: string[] = [];
    const errors: string[] = [];
    child.stdout
      .setEncoding("utf8")
      .on("data", (chunk: string) => output.push(chunk));
    child.stderr
      .setEncoding("utf8")
      .on("data", (chunk: string) => errors.push(chunk));
    child.stdin.end(JSON.stringify(payload));
    const [code] = await once(child, "close");
    expect(code, errors.join("")).toBe(0);
    return JSON.parse(output.join(""));
  }
  try {
    const start = JSON.parse((await invoke("daemon", "start")).stdout);
    expect(start).toMatchObject({ running: true, pid: expect.any(Number) });
    expect(JSON.parse((await invoke("daemon", "status")).stdout)).toEqual(
      start,
    );
    const filename = path.join(workspaceRoot, "transcript.jsonl");
    await writeFile(filename, "{}\n");
    const sourceId = "transcript.jsonl";
    expect(await hook("notify", { workspaceRoot, filename, sourceId })).toEqual(
      { ok: true },
    );
    await writeFile(filename, "{}\n{}\n");
    expect(await hook("notify", { workspaceRoot, filename, sourceId })).toEqual(
      { ok: true },
    );
    expect(await hook("drain", { workspaceRoot })).toEqual({ ok: true });
    expect(await hook("pull", { workspaceRoot, sessionId: "test" })).toEqual({
      delta: null,
    });
    const dshFilename = path.join(workspaceRoot, "dsh.jsonl.zstd");
    await writeFile(
      dshFilename,
      zstdCompressSync(Buffer.from('{"type":"session","version":4}\n')),
    );
    const { stdout } = await invoke(
      "hook",
      "dsh",
      "notify",
      JSON.stringify({
        workspaceRoot,
        filename: dshFilename,
        sourceId: "dsh-source",
      }),
    );
    expect(JSON.parse(stdout)).toEqual({ ok: true });
    await expect(
      invoke("hook", "claud", "pull", "invalid JSON"),
    ).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("claude"),
    });
    expect(
      JSON.parse((await invoke("drain", "--timeout", "5000")).stdout),
    ).toEqual({ ok: true });
    expect(await client.runtimeStatus({ workspaceRoot })).toMatchObject({
      cursors: {
        [sourceId]: { completedUnit: 2 },
        "dsh-source": { completedUnit: 1 },
      },
    });
    expect(JSON.parse((await invoke("daemon", "stop")).stdout)).toEqual({
      stopped: true,
    });
    expect(JSON.parse((await invoke("daemon", "status")).stdout)).toEqual({
      running: false,
    });
    expect(await client.stop()).toBe(false);
  } finally {
    await client.stop();
    await workspace.cleanup();
  }
}, 60_000);

it("lazily starts one real daemon, authenticates HTTP and shuts down when idle", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global");
  const client = new ArmDaemonClient({
    stateRoot,
    entrypoint: bin,
    idleShutdownMs: 1400,
  });
  try {
    const [info, other] = await Promise.all([client.start(), client.start()]);
    expect(other.pid).toBe(info.pid);
    expect(info.pid).not.toBe(process.pid);
    expect(info.token).toMatch(/^[a-f0-9]{64}$/u);
    const url = `http://127.0.0.1:${info.port}`;
    expect((await fetch(`${url}/health`)).status).toBe(401);
    const headers = { authorization: `Bearer ${info.token}` };
    expect((await fetch(`${url}/health`, { headers })).status).toBe(200);
    expect(
      (
        await fetch(`${url}/v1/delta/pull`, {
          method: "POST",
          headers,
          body: "{}",
        })
      ).status,
    ).toBe(400);
    const filename = path.join(workspace.workspaceRoot, "transcript.jsonl");
    await writeFile(filename, "{}\n");
    await client.notifyTrajectory({
      workspaceRoot: workspace.workspaceRoot,
      sourceId: "transcript.jsonl",
      filename,
    });
    await client.drain({
      workspaceRoot: workspace.workspaceRoot,
      timeoutMs: 3000,
    });
    const live = await client.runtimeStatus({
      workspaceRoot: workspace.workspaceRoot,
    });
    expect(live).toMatchObject({
      committedVersion: 0,
      busy: false,
      cursors: { "transcript.jsonl": { completedUnit: 1 } },
    });
    expect(
      await client.pullDelta({
        workspaceRoot: workspace.workspaceRoot,
        host: "test",
        sessionId: "session",
      }),
    ).toBeNull();
    expect(
      await client.telemetry({ workspaceRoot: workspace.workspaceRoot }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "notify", lineLag: 1 }),
        expect.objectContaining({ event: "batch" }),
      ]),
    );
    await expect
      .poll(async () => (await client.status())?.pid, {
        timeout: 6000,
        interval: 100,
      })
      .toBeUndefined();
    for (let attempt = 0; attempt < 30; attempt += 1) {
      try {
        await readFile(path.join(stateRoot, "daemon.json"));
      } catch (error) {
        if (
          error !== null &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        )
          break;
        throw error;
      }
      await delay(100);
    }
    await delay(50);
  } finally {
    await client.stop();
    await workspace.cleanup();
  }
}, 45_000);

it("removes signal listeners when a programmatically served daemon stops", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global");
  const client = new ArmDaemonClient({ stateRoot });
  const sigint = process.listenerCount("SIGINT");
  const sigterm = process.listenerCount("SIGTERM");
  try {
    await runCli(["daemon", "serve"], { stateRoot });
    expect(process.listenerCount("SIGINT")).toBe(sigint + 1);
    expect(process.listenerCount("SIGTERM")).toBe(sigterm + 1);
    expect(await client.stop()).toBe(true);
    expect(process.listenerCount("SIGINT")).toBe(sigint);
    expect(process.listenerCount("SIGTERM")).toBe(sigterm);
  } finally {
    await client.stop();
    await workspace.cleanup();
  }
});
