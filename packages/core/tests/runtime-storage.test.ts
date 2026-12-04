import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { DeltaSynchronizer } from "@/runtime/delta-synchronizer";
import { SemanticChangelog } from "@/runtime/semantic-changelog";
import { StateStore } from "@/runtime/state-store";
import { TelemetryCollector } from "@/runtime/telemetry";
import { WriterLock } from "@/runtime/writer-lock";
import { createTempWorkspace, type TempWorkspace } from "@/testing";

const workspaces: TempWorkspace[] = [];
afterEach(async () => {
  await Promise.all(
    workspaces.splice(0).map((workspace) => workspace.cleanup()),
  );
});

it("serializes state updates and recovers a lock left by an exited process", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const directory = path.join(workspace.workspaceRoot, "state");
  const lockDirectory = path.join(directory, "writer.lock");
  await mkdir(lockDirectory, { recursive: true });
  const child = spawn(process.execPath, ["-e", ""], {
    windowsHide: true,
    stdio: "ignore",
  });
  await once(child, "exit");
  await writeFile(
    path.join(lockDirectory, "owner.json"),
    JSON.stringify({ pid: child.pid, nonce: randomUUID(), timestamp: 0 }),
  );
  const store = new StateStore(directory);
  const release = await new WriterLock(lockDirectory).acquire();
  const queued = Array.from({ length: 8 }, () =>
    store.transaction(async (state) => {
      state.committedVersion++;
    }),
  );
  await release();
  const settled = await Promise.allSettled(queued);
  expect(settled.map(({ status }) => status)).toEqual(
    Array(8).fill("fulfilled"),
  );
  expect((await store.read()).committedVersion).toBe(8);
});

it("folds revisions and keeps the highest priority deltas within 6000 characters", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const directory = path.join(workspace.vault.memoryDirectory, ".state");
  const store = new StateStore(directory);
  const changelog = new SemanticChangelog(directory);
  const telemetry = new TelemetryCollector(directory);
  const sync = new DeltaSynchronizer(
    workspace.vault,
    store,
    changelog,
    telemetry,
  );
  await store.transaction(async (state) => {
    state.committedVersion = 3;
    state.syncCursors["host:session"] = 1;
  });
  await changelog.append({
    version: 2,
    changes: [{ id: "s1", status: "active", text: "Older version ^s1" }],
  });
  await changelog.append({
    version: 3,
    changes: [
      { id: "s1", status: "superseded", text: "Status updated ^s1" },
      { id: "s2", status: "stale", text: "too large ".repeat(800) + " ^s2" },
      { id: "s3", status: "active", text: "Current fact ^s3" },
    ],
  });
  const result = await sync.pullDelta("host", "session");
  if (result === null) throw new Error("Missing semantic delta");
  expect(result.length).toBeLessThanOrEqual(6000);
  expect(result).toMatch(
    /version=3.*\n.*\n- Current fact \^s3\n- Status updated \^s1/u,
  );
  expect(result).not.toContain("Older version");
  expect(result).not.toContain("too large");
  expect(await sync.pullDelta("host", "session")).toBeNull();
  expect(await telemetry.read()).toMatchObject([
    { event: "pull", committedVersionLag: 2 },
    { committedVersionLag: 0 },
  ]);
});
