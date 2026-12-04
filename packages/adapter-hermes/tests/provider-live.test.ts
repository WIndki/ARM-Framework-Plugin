import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ArmDaemon } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { it } from "vitest";
import { HermesSqliteTrajectoryReader } from "@/reader";

const exec = promisify(execFile);

it("uses the live Bearer-authenticated daemon from the Python provider", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "daemon-state");
  const hermesHome = path.join(workspace.workspaceRoot, ".hermes");
  await mkdir(hermesHome, { recursive: true });
  const dbPath = path.join(hermesHome, "state.db");
  const database = new DatabaseSync(dbPath);
  database.exec(
    "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL)",
  );
  database
    .prepare(
      "INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)",
    )
    .run("s1", "developer", "metadata");
  const daemon = new ArmDaemon(stateRoot, 60_000);
  daemon.registerReaderFactory(
    "hermes",
    async (input) =>
      new HermesSqliteTrajectoryReader({
        sourceId: input.sourceId,
        sessionId: input.readerOptions?.sessionId ?? input.sourceId,
        dbPath: input.readerOptions?.dbPath ?? dbPath,
      }),
  );
  try {
    await daemon.start();
    const provider = fileURLToPath(
      new URL("../python/arm_memory_provider.py", import.meta.url),
    );
    const program =
      "import runpy,sys; P=runpy.run_path(sys.argv[1])['MemoryProvider'](); P.initialize('s1',agent_workspace=sys.argv[2],hermes_home=sys.argv[3]); assert P.get_tool_schemas()==[]; assert P.prefetch('q')==''; P.sync_turn('u','a',session_id='s1'); P.shutdown()";
    try {
      await exec(
        "python",
        ["-c", program, provider, workspace.workspaceRoot, hermesHome],
        {
          env: { ...process.env, ARM_STATE_DIR: stateRoot },
          windowsHide: true,
        },
      );
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === 9009))
        throw error;
    }
  } finally {
    database.close();
    await daemon.stop();
    await workspace.cleanup();
  }
}, 30_000);
