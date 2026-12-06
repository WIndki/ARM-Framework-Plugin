import { execFile } from "node:child_process";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { ArmDaemonClient } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";

const bin = path.resolve(import.meta.dirname, "../dist/bin.js");
const exec = promisify(execFile);

it("registers all daemon readers through the built CLI and launches it from PATH", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const stateRoot = path.join(root, "daemon-state");
  const binDirectory = path.join(root, "bin with spaces");
  const dbPath = path.join(root, "state.db");
  const windows = process.platform === "win32";
  const launcher = path.join(binDirectory, windows ? "arm.cmd" : "arm");
  const originalPath = process.env.PATH;
  const originalEntrypoint = process.env.ARM_CLI_ENTRYPOINT;
  const client = new ArmDaemonClient({ stateRoot, idleShutdownMs: 1000 });
  try {
    await mkdir(binDirectory);
    await writeFile(
      launcher,
      windows
        ? `@"${process.execPath}" "${bin}" %*\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${bin}" "$@"\n`,
    );
    if (!windows) await chmod(launcher, 0o755);
    const files = [
      {
        host: "claude",
        filename: "claude.jsonl",
        record: { type: "file-history-snapshot" },
      },
      {
        host: "codex",
        filename: "codex.jsonl",
        record: { type: "session_meta" },
      },
      {
        host: "dsh",
        filename: "dsh.jsonl",
        record: { type: "session", version: 4 },
      },
      {
        host: "openclaw",
        filename: "openclaw.jsonl",
        record: { type: "session" },
      },
    ];
    for (const { filename, record } of files)
      await writeFile(path.join(root, filename), `${JSON.stringify(record)}\n`);
    const database = new DatabaseSync(dbPath);
    try {
      database.exec(
        "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL)",
      );
      database
        .prepare("INSERT INTO messages VALUES (?, ?, ?, ?)")
        .run(1, "hermes-s1", "developer", "metadata");
    } finally {
      database.close();
    }
    process.env.PATH = [binDirectory, originalPath].join(path.delimiter);
    delete process.env.ARM_CLI_ENTRYPOINT;
    expect(await client.start()).toMatchObject({ pid: expect.any(Number) });
    for (const { host, filename } of files)
      await client.notifyTrajectory({
        workspaceRoot: root,
        filename,
        sourceId: host,
        host,
      });
    await client.notifyTrajectory({
      workspaceRoot: root,
      sourceId: "state.db#session:hermes-s1",
      filename: "state.db",
      host: "hermes",
      readerOptions: { dbPath: "state.db" },
    });
    const { stdout } = await exec(
      process.execPath,
      [
        bin,
        "hook",
        "codex",
        "notify",
        JSON.stringify({
          workspaceRoot: root,
          filename: "codex.jsonl",
          sessionId: "codex-argv",
          sourceId: "codex-argv",
        }),
      ],
      { env: { ...process.env, ARM_STATE_DIR: stateRoot } },
    );
    await client.drain({ workspaceRoot: root, timeoutMs: 15_000 });
    expect(JSON.parse(stdout)).toEqual({ ok: true });
    expect(await client.runtimeStatus({ workspaceRoot: root })).toMatchObject({
      cursors: {
        claude: { completedUnit: 1 },
        codex: { completedUnit: 1 },
        dsh: { completedUnit: 1 },
        openclaw: { completedUnit: 1 },
        "state.db#session:hermes-s1": { completedUnit: 1 },
        "codex-argv": { completedUnit: 1 },
      },
    });
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    if (originalEntrypoint === undefined) delete process.env.ARM_CLI_ENTRYPOINT;
    else process.env.ARM_CLI_ENTRYPOINT = originalEntrypoint;
    for (let attempt = 0; attempt < 40 && (await client.status()); attempt++) {
      await client.stop();
      await delay(50);
    }
    await workspace.cleanup();
  }
}, 60_000);
