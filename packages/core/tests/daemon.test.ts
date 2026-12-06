import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { ZodError } from "zod";
import {
  ArmDaemon,
  ArmDaemonClient,
  JsonlTrajectoryReader,
  StateStore,
  saveArmConfig,
} from "@/index";
import { daemonHeaders, daemonUrl } from "@/runtime/daemon-protocol";
import { WriterLock } from "@/runtime/writer-lock";
import { createTempWorkspace, createTestTrajectoryReader } from "@/testing";

it("serves authenticated requests, drains a filtered trajectory and removes its daemon info", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const daemon = new ArmDaemon(stateRoot);
  const client = new ArmDaemonClient({ stateRoot });
  const scope = { workspaceRoot: workspace.workspaceRoot };
  try {
    const info = await daemon.start();
    const response = await fetch(`http://127.0.0.1:${info.port}/health`);
    expect(response.status).toBe(401);
    await response.text();
    await expect(client.status()).resolves.toEqual(info);
    await expect(client.runtimeStatus(scope)).resolves.toMatchObject({
      committedVersion: 0,
      diagnostics: { daemonRunning: true },
    });
    const filename = "transcript.jsonl";
    await createTestTrajectoryReader({
      ...scope,
      filename,
      records: [
        {
          role: "user",
          text: "<!-- arm:delta:start version=1 -->Injected memory<!-- arm:delta:end -->",
        },
      ],
    });
    await client.notifyTrajectory({ ...scope, sourceId: filename, filename });
    await client.drain({ ...scope, timeoutMs: 5000 });
    await expect(client.runtimeStatus(scope)).resolves.toMatchObject({
      busy: false,
      committedVersion: 0,
      cursors: { [filename]: { completedUnit: 1, scheduledUnit: 1 } },
    });
    await expect(
      client.pullDelta({ ...scope, host: "codex", sessionId: "session-1" }),
    ).resolves.toBeNull();
    await expect(client.telemetry(scope)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ event: "pull", committedVersionLag: 0 }),
      ]),
    );
    const stopped = await fetch(daemonUrl(info, "/v1/daemon/stop"), {
      method: "POST",
      headers: daemonHeaders(info),
      body: "{}",
    });
    expect(stopped.headers.get("connection")).toBe("close");
    await expect(stopped.json()).resolves.toEqual({ ok: true });
    await expect(
      stat(path.join(stateRoot, "daemon.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(client.status()).resolves.toBeUndefined();
  } finally {
    await daemon.stop();
    await workspace.cleanup();
  }
});

it.each([false, true])(
  "closes the listener with malformed daemon metadata (force=%s)",
  async (force) => {
    const workspace = await createTempWorkspace();
    const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
    const daemon = new ArmDaemon(stateRoot);
    const filename = path.join(stateRoot, "daemon.json");
    try {
      const info = await daemon.start();
      await writeFile(filename, "{");
      await expect(daemon.stop(500, undefined, { force })).resolves.toBe(true);
      expect(daemon.stoppedSignal.aborted).toBe(true);
      await expect(fetch(daemonUrl(info, "/health"))).rejects.toThrow();
      expect(await readFile(filename, "utf8")).toBe("{");
    } finally {
      await daemon.stop(500, undefined, { force: true });
      await workspace.cleanup();
    }
  },
);

it("reloads the idle runtime after configuration changes and rejects unknown reader hosts", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const daemon = new ArmDaemon(stateRoot);
  const client = new ArmDaemonClient({ stateRoot });
  const scope = { workspaceRoot: workspace.workspaceRoot };
  const reader = await createTestTrajectoryReader({ ...scope, records: [{}] });
  const request = {
    ...scope,
    sourceId: reader.sourceId,
    filename: reader.filename,
  };
  let closed = 0;
  class TrackedReader extends JsonlTrajectoryReader {
    close() {
      closed++;
    }
  }
  daemon.registerReaderFactory(
    "tracked",
    () => new TrackedReader(reader.sourceId, reader.filename, () => null),
  );
  try {
    await saveArmConfig(scope, { enabled: false });
    await daemon.start();
    await expect(
      client.notifyTrajectory({ ...request, host: "unknown" }),
    ).rejects.toThrow(
      "No trajectory reader factory registered for host: unknown",
    );
    await client.notifyTrajectory({ ...request, host: "tracked" });
    await expect(stat(workspace.vault.activeFilename)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await saveArmConfig(scope, { enabled: true });
    await client.notifyTrajectory({ ...request, host: "tracked" });
    await client.drain({ ...scope, timeoutMs: 4000 });
    expect(closed).toBe(1);
    expect(
      (await client.runtimeStatus(scope))?.cursors[reader.sourceId]
        ?.completedUnit,
    ).toBe(1);
  } finally {
    await daemon.stop();
    await workspace.cleanup();
  }
});

it("returns false when a busy daemon rejects a stop request", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const daemon = new ArmDaemon(stateRoot);
  const client = new ArmDaemonClient({ stateRoot });
  const scope = { workspaceRoot: workspace.workspaceRoot };
  const reader = await createTestTrajectoryReader({ ...scope, records: [{}] });
  const release = await new WriterLock(
    path.join(workspace.vault.memoryDirectory, ".state", "batch.lock"),
  ).acquire();
  try {
    await daemon.start();
    await client.notifyTrajectory({
      ...scope,
      sourceId: reader.sourceId,
      filename: reader.filename,
    });
    await expect(client.stop()).resolves.toBe(false);
  } finally {
    await release();
    try {
      await client.drain({ ...scope, timeoutMs: 4000 });
    } finally {
      await daemon.stop();
      await workspace.cleanup();
    }
  }
});

it("preserves the conflict status and message for pending trajectories", async () => {
  const workspace = await createTempWorkspace();
  const scope = { workspaceRoot: workspace.workspaceRoot };
  const stateRoot = path.join(scope.workspaceRoot, "daemon-state");
  const daemon = new ArmDaemon(stateRoot);
  const client = new ArmDaemonClient({ stateRoot });
  try {
    await workspace.vault.initialize();
    const store = new StateStore(
      path.join(workspace.vault.memoryDirectory, ".state"),
    );
    await store.transaction(async (state) => {
      state.cursors["transcript.jsonl"] = {
        completedUnit: 0,
        scheduledUnit: 1,
      };
    });
    await daemon.start();
    await expect(
      client.drain({ ...scope, timeoutMs: 2000 }),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: "Unfinished trajectories require notification: transcript.jsonl",
    });
  } finally {
    await daemon.stop(500, undefined, { force: true });
    await workspace.cleanup();
  }
});

it("forces shutdown while a batch is waiting for its lock", async () => {
  const workspace = await createTempWorkspace();
  const scope = { workspaceRoot: workspace.workspaceRoot };
  const stateRoot = path.join(scope.workspaceRoot, "daemon-state");
  const daemon = new ArmDaemon(stateRoot);
  const client = new ArmDaemonClient({ stateRoot });
  const source = await createTestTrajectoryReader({ ...scope, records: [{}] });
  let closed = false;
  class TrackedReader extends JsonlTrajectoryReader {
    close() {
      closed = true;
    }
  }
  daemon.registerReaderFactory(
    "tracked",
    () => new TrackedReader(source.sourceId, source.filename, () => null),
  );
  const directory = path.join(workspace.vault.memoryDirectory, ".state");
  const release = await new WriterLock(
    path.join(directory, "batch.lock"),
  ).acquire();
  try {
    const info = await daemon.start();
    await client.notifyTrajectory({
      ...scope,
      host: "tracked",
      sourceId: source.sourceId,
      filename: source.filename,
    });
    await expect(client.runtimeStatus(scope)).resolves.toMatchObject({
      busy: true,
    });
    await expect(daemon.stop(500, undefined, { force: true })).resolves.toBe(
      true,
    );
    await expect.poll(() => closed).toBe(true);
    await expect(
      stat(path.join(stateRoot, "daemon.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fetch(daemonUrl(info, "/health"))).rejects.toThrow();
    expect(
      (await new StateStore(directory).read()).cursors[source.sourceId],
    ).toMatchObject({ completedUnit: 0, scheduledUnit: 1 });
  } finally {
    await release();
    await daemon.stop(500, undefined, { force: true });
    await workspace.cleanup();
  }
});

it("serves read-only status when pending runtime initialization fails", async () => {
  const workspace = await createTempWorkspace();
  const scope = { workspaceRoot: workspace.workspaceRoot };
  const daemon = new ArmDaemon(path.join(scope.workspaceRoot, "daemon-state"));
  const client = new ArmDaemonClient({ stateRoot: daemon.stateRoot });
  const store = new StateStore(
    path.join(workspace.vault.memoryDirectory, ".state"),
  );
  try {
    await workspace.vault.initialize();
    await store.transaction(async (state) => {
      state.committedVersion = 1;
    });
    const info = await daemon.start();
    const release = await store.lock.acquire();
    const message = "Memory version differs from scheduler state";
    const pull = client.pullDelta({
      ...scope,
      host: "codex",
      sessionId: "session-1",
    });
    void pull.catch(() => {});
    await delay(100);
    const query = new URLSearchParams(scope);
    const status = fetch(daemonUrl(info, `/v1/status?${query}`), {
      headers: daemonHeaders(info),
    });
    try {
      await expect(Promise.race([status, delay(150)])).resolves.toBeUndefined();
    } finally {
      await release();
    }
    const response = await status;
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      busy: false,
      committedVersion: 1,
    });
    await expect(pull).rejects.toThrow(message);
  } finally {
    await daemon.stop(500, undefined, { force: true });
    await workspace.cleanup();
  }
});

it("evicts idle runtimes on scope changes and requires a session ID for session scope", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const daemon = new ArmDaemon(stateRoot);
  const client = new ArmDaemonClient({ stateRoot });
  const scope = { workspaceRoot: workspace.workspaceRoot };
  const reader = await createTestTrajectoryReader({ ...scope, records: [{}] });
  const request = {
    ...scope,
    host: "tracked",
    sourceId: reader.sourceId,
    filename: reader.filename,
  };
  const closed: Array<string | undefined> = [];
  daemon.registerReaderFactory("tracked", ({ sessionId }) => {
    class TrackedReader extends JsonlTrajectoryReader {
      close() {
        closed.push(sessionId);
      }
    }
    return new TrackedReader(reader.sourceId, reader.filename, () => null);
  });
  try {
    await saveArmConfig(scope, { enabled: false, memoryScope: "workspace" });
    await daemon.start();
    await client.notifyTrajectory(request);
    await saveArmConfig(scope, { enabled: false, memoryScope: "session" });
    await expect(client.notifyTrajectory(request)).rejects.toThrow(
      "sessionId is required",
    );
    await expect(client.runtimeStatus(scope)).rejects.toThrow(
      "sessionId is required",
    );
    for (const sessionId of ["first", "second"])
      await client.notifyTrajectory({ ...request, sessionId });
    expect(closed).toEqual([undefined]);
    await expect(
      client.runtimeStatus({ ...scope, sessionId: "first" }),
    ).resolves.toMatchObject({ busy: false });
    await saveArmConfig(scope, { enabled: false, memoryScope: "workspace" });
    await client.notifyTrajectory(request);
    expect(closed).toEqual([undefined, "first", "second"]);
  } finally {
    await daemon.stop();
    await workspace.cleanup();
  }
});

it("validates each IPC payload before starting a daemon or opening a connection", async () => {
  const workspace = await createTempWorkspace();
  try {
    let starts = 0;
    const client = new ArmDaemonClient({
      stateRoot: workspace.workspaceRoot,
      entrypoint: () => {
        starts++;
        throw new Error("Unexpected daemon launch");
      },
    });
    const scope = { workspaceRoot: workspace.workspaceRoot };
    await expect(
      client.pullDelta({ ...scope, host: "bad:host", sessionId: "valid" }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      client.notifyTrajectory({
        ...scope,
        sourceId: "",
        filename: "transcript.jsonl",
      }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      client.drain({ ...scope, timeoutMs: 0 }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      client.telemetry({ ...scope, sessionId: "../invalid" }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      client.runtimeStatus({ workspaceRoot: " " }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(starts).toBe(0);
  } finally {
    await workspace.cleanup();
  }
});

it("reports a child process that exits before becoming ready", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const client = new ArmDaemonClient({
    stateRoot,
    entrypoint: path.join(workspace.workspaceRoot, "missing.js"),
  });
  try {
    await expect(client.start()).rejects.toThrow(
      "ARM daemon exited before becoming ready (1)",
    );
  } finally {
    await workspace.cleanup();
  }
}, 4000);

it("recovers when two clients start a cold daemon and one child loses the lock", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const entrypoint = path.join(workspace.workspaceRoot, "serve.mjs");
  const core = new URL("../dist/index.js", import.meta.url);
  const barrier = path.join(workspace.workspaceRoot, "launches");
  await writeFile(
    entrypoint,
    [
      'import { appendFile, readFile } from "node:fs/promises";',
      'import { setTimeout as delay } from "node:timers/promises";',
      `import { ArmDaemon } from ${JSON.stringify(core.href)};`,
      `const barrier = ${JSON.stringify(barrier)};`,
      'await appendFile(barrier, "launched\\n");',
      "const deadline = Date.now() + 5000;",
      'while ((await readFile(barrier, "utf8")).split("\\n").length < 3) {',
      '  if (Date.now() >= deadline) throw new Error("Second child did not start");',
      "  await delay(5);",
      "}",
      "await new ArmDaemon(process.env.ARM_STATE_DIR, 3000).start();",
    ].join("\n"),
  );
  const first = new ArmDaemonClient({ stateRoot, entrypoint });
  const second = new ArmDaemonClient({ stateRoot, entrypoint });
  try {
    const [winner, recovered] = await Promise.all([
      first.start(),
      second.start(),
    ]);
    expect(recovered).toEqual(winner);
    expect(await readFile(barrier, "utf8")).toBe("launched\nlaunched\n");
  } finally {
    await first.stop();
    await new WriterLock(path.join(stateRoot, "daemon.lock")).run(
      async () => {},
    );
    await workspace.cleanup();
  }
}, 12_000);
