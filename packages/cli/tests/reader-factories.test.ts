import { writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createClaudeTrajectoryReader } from "@windki/arm-claude";
import { createCodexTrajectoryReader } from "@windki/arm-codex";
import { ArmDaemon, ArmDaemonClient } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { createHermesTrajectoryReader } from "@windki/arm-hermes";
import { expect, it } from "vitest";
import { runCli } from "@/index";

it("registers Claude, Codex and Hermes readers and accepts Codex notify argv JSON", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const claudeFile = path.join(workspace.workspaceRoot, "claude.jsonl");
  const codexFile = path.join(workspace.workspaceRoot, "codex.jsonl");
  const dbPath = path.join(workspace.workspaceRoot, "state.db");
  await writeFile(
    claudeFile,
    `${JSON.stringify({ type: "file-history-snapshot" })}\n`,
  );
  await writeFile(codexFile, `${JSON.stringify({ type: "session_meta" })}\n`);
  const database = new DatabaseSync(dbPath);
  database.exec(
    "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL)",
  );
  database
    .prepare("INSERT INTO messages VALUES (?, ?, ?, ?)")
    .run(1, "hermes-s1", "developer", "metadata");
  const calls: string[] = [];
  const hermesReaders: Array<{ close(): void }> = [];
  const daemon = new ArmDaemon(stateRoot, 60_000);
  daemon.registerReaderFactory("claude", (input) => {
    calls.push("claude");
    return createClaudeTrajectoryReader({
      sourceId: input.sourceId,
      transcriptPath: input.filename,
    });
  });
  daemon.registerReaderFactory("codex", (input) => {
    calls.push("codex");
    return createCodexTrajectoryReader({
      sourceId: input.sourceId,
      filename: input.filename,
    });
  });
  daemon.registerReaderFactory("hermes", (input) => {
    calls.push("hermes");
    const pending = createHermesTrajectoryReader({
      sourceId: input.sourceId,
      sessionId: input.readerOptions?.sessionId ?? input.sourceId,
      ...(input.readerOptions?.dbPath
        ? { dbPath: input.readerOptions.dbPath }
        : {}),
    });
    return pending.then((reader) => {
      hermesReaders.push(reader as unknown as { close(): void });
      return reader;
    });
  });
  const client = new ArmDaemonClient({ stateRoot });
  try {
    await daemon.start();
    await Promise.all([
      client.notifyTrajectory({
        workspaceRoot: workspace.workspaceRoot,
        sourceId: "claude-s1",
        filename: claudeFile,
        host: "claude",
      }),
      client.notifyTrajectory({
        workspaceRoot: workspace.workspaceRoot,
        sourceId: "codex-s1",
        filename: codexFile,
        host: "codex",
      }),
      client.notifyTrajectory({
        workspaceRoot: workspace.workspaceRoot,
        sourceId: "state.db#session:hermes-s1",
        filename: "state.db",
        host: "hermes",
        readerOptions: { sessionId: "hermes-s1", dbPath },
      }),
    ]);
    const output: string[] = [];
    await runCli(
      [
        "hook",
        "codex",
        "notify",
        JSON.stringify({
          workspaceRoot: workspace.workspaceRoot,
          filename: codexFile,
          "thread-id": "codex-argv",
        }),
      ],
      {
        stateRoot,
        cwd: workspace.workspaceRoot,
        stdout: (value) => output.push(value),
      },
    );
    await client.drain({
      workspaceRoot: workspace.workspaceRoot,
      timeoutMs: 5000,
    });
    expect(JSON.parse(output.join("")).ok).toBe(true);
    expect(calls).toEqual(
      expect.arrayContaining(["claude", "codex", "hermes"]),
    );
    expect(
      await client.runtimeStatus({ workspaceRoot: workspace.workspaceRoot }),
    ).toMatchObject({
      cursors: {
        "claude-s1": { completedUnit: 1 },
        "codex-s1": { completedUnit: 1 },
        "state.db#session:hermes-s1": { completedUnit: 1 },
        "codex-argv": { completedUnit: 1 },
      },
    });
  } finally {
    for (const reader of hermesReaders) reader.close();
    await new Promise((resolve) => setTimeout(resolve, 250));
    database.close();
    await daemon.stop();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await workspace.cleanup();
  }
}, 30_000);
