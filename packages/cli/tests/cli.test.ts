import { Buffer } from "node:buffer";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ArmDaemonClient } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { z } from "zod";
import { HookRegistry, readHookStdin } from "@/hooks";

const bin = fileURLToPath(new URL("../dist/bin.js", import.meta.url));
const exec = promisify(execFile);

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
    expect(JSON.parse((await invoke("verify")).stdout)).toMatchObject({
      valid: true,
    });
    expect(JSON.parse((await invoke("status")).stdout)).toMatchObject({
      committedVersion: 0,
      busy: false,
    });
    await invoke("config", "set", "apiKey", "test-only-key");
    expect(JSON.parse((await invoke("config", "get", "apiKey")).stdout)).toBe(
      "***",
    );
    expect((await invoke("config", "show")).stdout).not.toContain(
      "test-only-key",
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
}, 20_000);

it("dispatches registered hooks, rejects invalid events and bounds stdin", async () => {
  const hooks = new HookRegistry();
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
  const atLimit = Buffer.from(JSON.stringify("x".repeat(64 * 1024 - 2)));
  await expect(readHookStdin(Readable.from([atLimit]))).resolves.toHaveLength(
    64 * 1024 - 2,
  );
  await expect(
    readHookStdin(Readable.from([atLimit, Buffer.from(" ")])),
  ).rejects.toThrow("64 KiB");
  const stream = new PassThrough();
  await expect(readHookStdin(stream, 15)).rejects.toThrow(
    "Timed out reading hook stdin",
  );
  expect(stream.destroyed).toBe(true);
});

it("starts the WebUI from arm ui and prints the bound URL", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "ui-state");
  const child = spawn(
    process.execPath,
    [bin, "ui", "--port=0", "--workspace", workspace.workspaceRoot],
    {
      cwd: workspace.workspaceRoot,
      env: { ...process.env, ARM_STATE_DIR: stateRoot },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  try {
    const [chunk] = await once(child.stdout, "data");
    const url = String(chunk).trim();
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/u);
    expect((await fetch(url)).status).toBe(200);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    if (child.exitCode === null && child.signalCode === null)
      await once(child, "close");
    await workspace.cleanup();
  }
});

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
    const child = spawn(process.execPath, [bin, "hook", "test", event], {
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
    expect(
      JSON.parse((await invoke("drain", "--timeout", "5000")).stdout),
    ).toEqual({ ok: true });
    expect(await client.runtimeStatus({ workspaceRoot })).toMatchObject({
      cursors: { [sourceId]: { completedUnit: 2 } },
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
}, 30_000);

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
}, 20_000);
