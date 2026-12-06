import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  appendFile,
  mkdir,
  readFile,
  utimes,
  writeFile,
} from "node:fs/promises";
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

it("trims existing telemetry when a foreground event is appended", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const directory = path.join(workspace.workspaceRoot, "state");
  const collector = new TelemetryCollector(directory);
  await collector.append("notify", { sourceId: "first" });
  const filename = path.join(directory, "telemetry.jsonl");
  const line = await readFile(filename, "utf8");
  await writeFile(filename, line.repeat(2001));

  const reopened = new TelemetryCollector(directory);
  await reopened.append("pull", { sourceId: "latest" });
  const records = await reopened.read();
  expect(records).toHaveLength(2000);
  expect(records.at(-1)).toMatchObject({ event: "pull", sourceId: "latest" });
  expect((await readFile(filename, "utf8")).trimEnd().split("\n")).toHaveLength(
    2000,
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

it("recovers expired ownership and corrupt metadata and cancels lock waiters", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const directory = path.join(workspace.workspaceRoot, "writer.lock");
  const filename = path.join(directory, "owner.json");
  const lock = new WriterLock(directory, 10_000);

  await mkdir(directory);
  await writeFile(
    filename,
    JSON.stringify({ nonce: randomUUID(), pid: process.pid, timestamp: 0 }),
  );
  await (await lock.acquire())();

  await mkdir(directory);
  await writeFile(filename, "{");
  await utimes(filename, 0, 0);
  await utimes(directory, 0, 0);
  const release = await lock.acquire();
  try {
    const controller = new AbortController();
    const waiting = lock.acquire(5000, controller.signal);
    const canceled = new Error("Canceled lock wait");
    controller.abort(canceled);
    await expect(waiting).rejects.toBe(canceled);
  } finally {
    await release();
  }
});

it("reads a semantic changelog range across chunks and stops before older rows", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const directory = workspace.workspaceRoot;
  const changelog = new SemanticChangelog(directory);
  await expect(changelog.readRange(0, 1)).resolves.toEqual([]);
  const filename = path.join(directory, "semantic-changelog.jsonl");
  await appendFile(filename, "{\n");
  const entries = Array.from({ length: 6 }, (_, index) => ({
    version: index + 2,
    changes: [
      {
        id: "s1",
        status: "active" as const,
        text: "变化🙂".repeat(3800) + index,
      },
    ],
  }));
  for (const entry of entries) await changelog.append(entry);
  await expect(changelog.readRange(2, 6)).resolves.toEqual(entries.slice(1, 5));
  await expect(changelog.readRange(7, 8)).resolves.toEqual([]);
  await expect(changelog.read()).rejects.toBeInstanceOf(SyntaxError);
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
      { id: "s2", status: "stale", text: `${"too large ".repeat(800)} ^s2` },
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

it("returns the committed delta when the telemetry file is unavailable", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const directory = path.join(workspace.vault.memoryDirectory, ".state");
  const store = new StateStore(directory);
  const changelog = new SemanticChangelog(directory);
  const sync = new DeltaSynchronizer(
    workspace.vault,
    store,
    changelog,
    new TelemetryCollector(directory),
  );
  await store.transaction(async (state) => {
    state.committedVersion = 2;
    state.syncCursors["host:session"] = 1;
  });
  await changelog.append({
    version: 2,
    changes: [{ id: "s1", status: "active", text: "Updated preference ^s1" }],
  });
  await mkdir(path.join(directory, "telemetry.jsonl"));
  await expect(sync.pullDelta("host", "session")).resolves.toContain(
    "Updated preference ^s1",
  );
  expect((await store.read()).syncCursors["host:session"]).toBe(2);
});
