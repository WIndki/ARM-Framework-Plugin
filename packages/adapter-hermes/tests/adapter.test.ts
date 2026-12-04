import { execFile } from "node:child_process";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ProvenanceVerifier } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { HermesSqliteTrajectoryReader } from "@/reader";

const exec = promisify(execFile);

it("reads real Hermes rows, validates range bounds and verifies Episodic provenance", async () => {
  const workspace = await createTempWorkspace();
  const dbPath = path.join(workspace.workspaceRoot, "state.db");
  const writer = new DatabaseSync(dbPath);
  writer.exec(
    "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL)",
  );
  const insert = writer.prepare(
    "INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)",
  );
  insert.run("s1", "user", "first");
  insert.run("s1", "assistant", "second");
  const reader = new HermesSqliteTrajectoryReader({ dbPath, sessionId: "s1" });
  try {
    expect(
      (await reader.readSince(0)).entries.map((entry) => entry.unit),
    ).toEqual([1, 2]);
    expect(
      (await reader.readSince(1)).entries.map((entry) => entry.unit),
    ).toEqual([2]);
    await expect(
      reader.validateRef({ source: reader.sourceId, startUnit: 1 }),
    ).resolves.toEqual({ valid: true });
    await expect(
      reader.validateRef({ source: reader.sourceId, startUnit: 1, endUnit: 3 }),
    ).resolves.toMatchObject({ valid: false });
    await expect(
      reader.validateRef({ source: "state.db#session:other", startUnit: 1 }),
    ).resolves.toMatchObject({ valid: false });
    insert.run("s1", "developer", "ignored");
    expect((await reader.readSince(2)).latestUnit).toBe(3);
    await workspace.vault.initialize();
    const committed = await workspace.vault.readSnapshot();
    const staged = {
      ...committed,
      activeContent: committed.activeContent.replace(
        "## Episodic\n",
        [
          "## Episodic",
          "",
          "A Hermes fact (state.db#session:s1:msg:1) ^e1",
          "",
        ].join("\n"),
      ),
    };
    const result = await new ProvenanceVerifier(workspace.vault).verify(
      committed,
      staged,
      [reader],
    );
    expect(result).toMatchObject({ valid: true });
  } finally {
    reader.close();
    writer.close();
    await workspace.cleanup();
  }
}, 20_000);

it("compiles the stdlib provider with Python when Python is available", async () => {
  const workspace = await createTempWorkspace();
  const providerPath = fileURLToPath(
    new URL("../python/arm_memory_provider.py", import.meta.url),
  );
  const cachePath = path.join(workspace.workspaceRoot, "python-cache");
  try {
    try {
      await exec("python", [
        "-X",
        `pycache_prefix=${cachePath}`,
        "-m",
        "py_compile",
        providerPath,
      ]);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 9009))
        throw error;
    }
  } finally {
    await workspace.cleanup();
  }
});
