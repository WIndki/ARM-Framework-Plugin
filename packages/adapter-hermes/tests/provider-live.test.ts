import { execFile } from "node:child_process";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { ArmDaemon, ArmDaemonClient } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { createHermesTrajectoryReader } from "@/reader";
import { python } from "./python";

const exec = promisify(execFile);

it.skipIf(!python)(
  "uses the live Bearer-authenticated daemon from the Python provider",
  async () => {
    if (!python) throw new Error("Python unavailable");
    const workspace = await createTempWorkspace();
    const { workspaceRoot } = workspace;
    const stateRoot = path.join(workspaceRoot, "daemon-state");
    const hermesHome = path.join(workspaceRoot, ".hermes");
    await mkdir(hermesHome, { recursive: true });
    const dbPath = path.join(hermesHome, "state.db");
    const database = new DatabaseSync(dbPath);
    const daemon = new ArmDaemon(stateRoot, 60_000);
    try {
      database.exec(
        "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL)",
      );
      const insert = database.prepare(
        "INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)",
      );
      insert.run("s1", "developer", "metadata");
      insert.run("s2", "developer", "metadata");
      daemon.registerReaderFactory("hermes", (input) =>
        createHermesTrajectoryReader({
          sourceId: input.sourceId,
          sessionId: input.readerOptions?.sessionId ?? input.sourceId,
          dbPath: input.readerOptions?.dbPath ?? dbPath,
        }),
      );
      await daemon.start();
      await exec(
        python,
        [
          "-B",
          path.join(import.meta.dirname, "live_provider.py"),
          workspaceRoot,
          hermesHome,
        ],
        {
          env: {
            ...process.env,
            ARM_DAEMON_URL: "",
            ARM_DAEMON_TOKEN: "",
            ARM_STATE_DIR: stateRoot,
          },
          windowsHide: true,
        },
      );
      const client = new ArmDaemonClient({ stateRoot });
      expect(await client.runtimeStatus({ workspaceRoot })).toMatchObject({
        cursors: {
          "state.db#session:s1": { completedUnit: 1 },
          "state.db#session:s2": { completedUnit: 2 },
        },
      });
    } finally {
      database.close();
      await daemon.stop();
      await workspace.cleanup();
    }
  },
  45_000,
);
