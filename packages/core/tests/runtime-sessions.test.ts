import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, it } from "vitest";
import { saveArmConfig } from "@/config/arm-config";
import { ArmRuntime } from "@/runtime/arm-runtime";
import { RuntimeSessions } from "@/runtime/runtime-sessions";
import { WriterLock } from "@/runtime/writer-lock";
import { createTempWorkspace, createTestTrajectoryReader } from "@/testing";

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("rejects a different workspace or session for an injected session runtime", async () => {
  const { workspaceRoot, cleanup } = await createTempWorkspace();
  const other = await createTempWorkspace();
  const runtime = await ArmRuntime.create({
    workspaceRoot,
    stateRoot: workspaceRoot,
    sessionId: "alpha",
    config: { memoryScope: "session" },
  });
  const sessions = new RuntimeSessions(runtime);
  try {
    await expect(
      sessions.run(workspaceRoot, "beta", async (active) => active),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      sessions.run(other.workspaceRoot, "alpha", async (active) => active),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      sessions.run(workspaceRoot, "alpha", async (active) => active),
    ).resolves.toBe(runtime);
  } finally {
    await sessions.close(async () => {});
    await other.cleanup();
    await cleanup();
  }
});

it("reloads the latest config after waiting for a closing session action", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const sessions = new RuntimeSessions();
  const entered = deferred();
  const release = deferred();
  try {
    await saveArmConfig({ workspaceRoot }, { maxDeltaChars: 100 });
    const first = sessions.run(workspaceRoot, "first", async (active) => {
      entered.resolve();
      await release.promise;
      return active;
    });
    await Promise.race([entered.promise, first]);
    const ending = sessions.endSession(workspaceRoot, "first", async () => {});
    await saveArmConfig({ workspaceRoot }, { maxDeltaChars: 200 });
    const next = sessions.run(workspaceRoot, "next", async (active) => active);
    await expect(Promise.race([next, delay(150)])).resolves.toBeUndefined();
    await saveArmConfig({ workspaceRoot }, { maxDeltaChars: 300 });
    release.resolve();
    const [oldRuntime, newRuntime] = await Promise.all([first, next, ending]);
    expect(oldRuntime?.config.maxDeltaChars).toBe(100);
    expect(newRuntime?.config.maxDeltaChars).toBe(300);
  } finally {
    release.resolve();
    await sessions.close(async () => {});
    await workspace.cleanup();
  }
});

it("shares a workspace runtime until its last session ends and reloads changed config when idle", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const sessions = new RuntimeSessions();
  const scope = { workspaceRoot };
  const reader = await createTestTrajectoryReader({ ...scope, records: [{}] });
  try {
    await saveArmConfig(scope, { enabled: true, maxDeltaChars: 4000 });
    const runtime = await sessions.run(
      workspaceRoot,
      "first",
      async (active) => active,
    );
    const peer = await sessions.run(
      workspaceRoot,
      "peer",
      async (active) => active,
    );
    expect(peer).toBe(runtime);
    if (!runtime) throw new Error("Runtime was not attached");
    runtime.registerReader(reader);
    const release = await new WriterLock(
      path.join(runtime.store.directory, "batch.lock"),
    ).acquire();
    try {
      await runtime.notifyTrajectory(reader.sourceId);
      await sessions.endSession(workspaceRoot, "first", async () => {});
      expect(runtime.scheduler.busy).toBe(true);
      await saveArmConfig(scope, { enabled: true, maxDeltaChars: 5000 });
      expect(
        await sessions.run(
          workspaceRoot,
          "peer",
          async (active) => active.config.maxDeltaChars,
        ),
      ).toBe(4000);
    } finally {
      await release();
    }
    const retiring = deferred();
    const releaseRetire = deferred();
    const ending = sessions.endSession(
      workspaceRoot,
      "peer",
      async (active) => {
        retiring.resolve();
        await releaseRetire.promise;
        expect(
          (await active.store.read()).cursors[reader.sourceId]?.completedUnit,
        ).toBe(1);
        await active.retireReader(reader);
      },
    );
    await Promise.race([retiring.promise, ending]);
    const attaching = sessions.run(
      workspaceRoot,
      "next",
      async (active) => active,
    );
    try {
      await expect(
        Promise.race([attaching, delay(150)]),
      ).resolves.toBeUndefined();
    } finally {
      releaseRetire.resolve();
    }
    const [reloaded] = await Promise.all([attaching, ending]);
    expect(reloaded).not.toBe(runtime);
    expect(reloaded?.config.maxDeltaChars).toBe(5000);
  } finally {
    await sessions.close(async () => {});
    await workspace.cleanup();
  }
});

it("keeps an ended workspace session's queued reader available for the final drain", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const sessions = new RuntimeSessions(undefined, { memoryScope: "workspace" });
  const first = await createTestTrajectoryReader({
    workspaceRoot,
    filename: "first.jsonl",
    records: [{}],
  });
  const second = await createTestTrajectoryReader({
    workspaceRoot,
    filename: "second.jsonl",
    records: [{}],
  });
  const retired: string[] = [];
  try {
    const runtime = await sessions.run(
      workspaceRoot,
      "first",
      async (active) => {
        active.registerReader(first);
        return active;
      },
    );
    if (!runtime) throw new Error("Runtime was not attached");
    await sessions.run(workspaceRoot, "second", () =>
      sessions.bindReader(workspaceRoot, "second", second),
    );
    const release = await new WriterLock(
      path.join(runtime.store.directory, "batch.lock"),
    ).acquire();
    try {
      await runtime.notifyTrajectory(second.sourceId);
      await runtime.notifyTrajectory(first.sourceId);
      await sessions.endSession(workspaceRoot, "first", async (active) => {
        await active.retireReader(first);
        retired.push(first.sourceId);
      });
      expect(retired).toEqual([]);
    } finally {
      await release();
    }
    await sessions.endSession(workspaceRoot, "second");
    expect(retired).toEqual([first.sourceId]);
    expect((await runtime.store.read()).cursors).toEqual({
      [first.sourceId]: { completedUnit: 1, scheduledUnit: 1, byteOffset: 3 },
      [second.sourceId]: { completedUnit: 1, scheduledUnit: 1, byteOffset: 3 },
    });
  } finally {
    await sessions.close();
    await workspace.cleanup();
  }
});

it("evicts a session runtime when its final drain times out while the worker is busy", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const sessions = new RuntimeSessions(undefined, { memoryScope: "session" });
  const reader = await createTestTrajectoryReader({
    workspaceRoot,
    records: [{}],
  });
  try {
    const runtime = await sessions.run(
      workspaceRoot,
      "first",
      async (active) => {
        await sessions.bindReader(workspaceRoot, "first", reader);
        return active;
      },
    );
    if (!runtime) throw new Error("Runtime was not attached");
    const release = await new WriterLock(
      path.join(runtime.store.directory, "batch.lock"),
    ).acquire();
    try {
      await runtime.notifyTrajectory(reader.sourceId);
      await expect(sessions.endSession(workspaceRoot, "first")).rejects.toThrow(
        "Timed out draining ARM scheduler",
      );
      expect(runtime.scheduler.busy).toBe(true);
      const next = await sessions.run(
        workspaceRoot,
        "first",
        async (active) => active,
      );
      expect(next).toBeInstanceOf(ArmRuntime);
      expect(next).not.toBe(runtime);
      await sessions.run(workspaceRoot, "first", () =>
        sessions.bindReader(workspaceRoot, "first", reader),
      );
    } finally {
      await release();
      await expect.poll(() => runtime.scheduler.busy).toBe(false);
    }
  } finally {
    await sessions.close();
    await workspace.cleanup();
  }
});

it("keeps the busy workspace runtime and reloads changed config once idle", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const sessions = new RuntimeSessions();
  const reader = await createTestTrajectoryReader({
    workspaceRoot,
    records: [{}],
  });
  const nextReader = await createTestTrajectoryReader({
    workspaceRoot,
    filename: "next.jsonl",
    records: [{}],
  });
  const retired: string[] = [];
  try {
    await saveArmConfig(
      { workspaceRoot },
      { memoryScope: "workspace", maxDeltaChars: 4000 },
    );
    const runtime = await sessions.run(
      workspaceRoot,
      "first",
      async (active) => active,
    );
    if (!runtime) throw new Error("Runtime was not attached");
    await sessions.bindReader(workspaceRoot, "first", reader);
    const release = await new WriterLock(
      path.join(runtime.store.directory, "batch.lock"),
    ).acquire();
    try {
      await runtime.notifyTrajectory(reader.sourceId);
      await expect(
        sessions.endSession(workspaceRoot, "first", async (active) => {
          await active.retireReader(reader);
          retired.push(reader.sourceId);
        }),
      ).rejects.toThrow("Timed out draining ARM scheduler");
      expect(runtime.scheduler.busy).toBe(true);
      expect(retired).toEqual([]);
      await saveArmConfig(
        { workspaceRoot },
        { memoryScope: "workspace", maxDeltaChars: 5000 },
      );
      const next = await sessions.run(
        workspaceRoot,
        "next",
        async (active) => active,
      );
      expect(next).toBe(runtime);
      expect(next?.config.maxDeltaChars).toBe(4000);
      await sessions.bindReader(workspaceRoot, "next", nextReader);
      await runtime.notifyTrajectory(nextReader.sourceId);
    } finally {
      await release();
    }
    await runtime.drain(5000);
    expect((await runtime.store.read()).cursors).toEqual({
      [reader.sourceId]: { completedUnit: 1, scheduledUnit: 1, byteOffset: 3 },
      [nextReader.sourceId]: {
        completedUnit: 1,
        scheduledUnit: 1,
        byteOffset: 3,
      },
    });
    await sessions.endSession(workspaceRoot, "next");
    expect(retired).toEqual([reader.sourceId]);
    const reloaded = await sessions.run(
      workspaceRoot,
      "reloaded",
      async (active) => active,
    );
    expect(reloaded).toBeInstanceOf(ArmRuntime);
    expect(reloaded).not.toBe(runtime);
    expect(reloaded?.config.maxDeltaChars).toBe(5000);
    expect(await sessions.close()).toContainEqual({
      status: "fulfilled",
      value: undefined,
    });
  } finally {
    await sessions.close();
    await workspace.cleanup();
  }
}, 10_000);
