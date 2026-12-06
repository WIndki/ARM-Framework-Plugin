import { Buffer } from "node:buffer";
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  rmdir,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { structuredPatch } from "diff";
import { afterEach, expect, it } from "vitest";
import {
  ArmConfigSchema,
  loadArmConfigOverrides,
  resolveStateRoot,
} from "@/config/arm-config";
import { ArmHarness } from "@/harness/arm-harness";
import { AiSdkMemorizerRunner } from "@/memorizer/ai-sdk-runner";
import { MemorizerAgent } from "@/memorizer/memorizer-agent";
import type {
  MemorizerRunner,
  MemorizerRunResult,
} from "@/memorizer/memorizer-runner";
import type { MemorizerTools } from "@/memorizer/tools";
import { ArmRuntime } from "@/runtime/arm-runtime";
import { AsyncScheduler } from "@/runtime/async-scheduler";
import { SemanticChangelog } from "@/runtime/semantic-changelog";
import { StateStore } from "@/runtime/state-store";
import { TelemetryCollector } from "@/runtime/telemetry";
import { WriterLock } from "@/runtime/writer-lock";
import {
  createTempWorkspace,
  createTestTrajectoryReader,
  ScriptedMemorizerRunner,
  type TempWorkspace,
} from "@/testing";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import type { WorkspaceSchedulerState } from "@/types/domain";

const workspaces: TempWorkspace[] = [];

it("reuses a validated preloaded config without reading config files again", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  await mkdir(stateRoot, { recursive: true });
  await writeFile(path.join(stateRoot, "config.json"), "{");
  const preloadedConfig = ArmConfigSchema.parse({ enabled: false });
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot,
    preloadedConfig,
  });
  expect(runtime.config).toBe(preloadedConfig);
});

function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function drainDuringNotification(phase: "initial scan" | "handoff") {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const { workspaceRoot, vault } = workspace;
  await vault.initialize();
  const reader = await createTestTrajectoryReader({
    workspaceRoot,
    records: [{}],
  });
  const entered = deferred();
  const resumeDrain = deferred();
  const published = deferred();
  const resumeNotify = deferred();
  class PausedStore extends StateStore {
    private pauseScan = phase === "initial scan";
    private pauseTransaction = true;

    override async read() {
      const pause = this.pauseScan;
      this.pauseScan = false;
      const state = await super.read();
      if (pause) {
        entered.resolve();
        await resumeDrain.promise;
      }
      return state;
    }

    override async transaction<T>(
      action: (
        state: WorkspaceSchedulerState,
        onFailure: (rollback: () => Promise<void>) => void,
      ) => Promise<T>,
    ): Promise<T> {
      const pause = this.pauseTransaction;
      this.pauseTransaction = false;
      const result = await super.transaction(action);
      if (pause) {
        published.resolve();
        await resumeNotify.promise;
      }
      return result;
    }
  }
  class PausedAgent extends MemorizerAgent {
    private pauseHandoff = phase === "handoff";

    override async generateHandoffSummary(signal?: AbortSignal) {
      if (this.pauseHandoff) {
        this.pauseHandoff = false;
        entered.resolve();
        await resumeDrain.promise;
      }
      return super.generateHandoffSummary(signal);
    }
  }
  const directory = path.join(vault.memoryDirectory, ".state");
  const store = new PausedStore(directory);
  const config = ArmConfigSchema.parse({});
  const scheduler = new AsyncScheduler(
    store,
    new ArmHarness(
      vault,
      new PausedAgent(new AiSdkMemorizerRunner(config), config.maxImageBytes),
      config,
    ),
    new SemanticChangelog(directory),
    new TelemetryCollector(directory, store.lock),
    new Map([[reader.sourceId, reader]]),
  );
  const draining = scheduler.drain(8000);
  void draining.catch(() => {});
  await Promise.race([entered.promise, draining]);
  const notification = scheduler.notify(reader.sourceId);
  try {
    await Promise.race([published.promise, notification]);
    resumeDrain.resolve();
    // 批次完成时，通知仍在等待状态事务返回。
    await draining;
    expect((await store.read()).cursors[reader.sourceId]?.completedUnit).toBe(
      1,
    );
  } finally {
    resumeDrain.resolve();
    resumeNotify.resolve();
    await Promise.allSettled([draining, notification]);
    await scheduler.abort();
  }
}

it.each(["initial scan", "handoff"] as const)(
  "drains a cursor published during %s before notify queues it",
  drainDuringNotification,
  10_000,
);

it("reports an unregistered pending cursor as a conflict", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
  });
  await runtime.store.transaction(async (state) => {
    state.cursors["external.jsonl"] = { completedUnit: 0, scheduledUnit: 1 };
  });
  await expect(runtime.drain()).rejects.toMatchObject({
    statusCode: 409,
    code: "PENDING_TRAJECTORIES",
  });
});

it("warns when notify and cursor advancement cannot append telemetry", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const { workspaceRoot } = workspace;
  const runtime = await ArmRuntime.create({
    workspaceRoot,
    stateRoot: workspaceRoot,
  });
  const reader = await createTestTrajectoryReader({
    workspaceRoot,
    records: [{}],
  });
  runtime.registerReader(reader);
  const telemetry = path.join(runtime.store.directory, "telemetry.jsonl");
  await mkdir(telemetry);
  const warnings: Error[] = [];
  const onWarning = (warning: Error) => {
    if (/^Error: (EISDIR|EPERM):/u.test(warning.message))
      warnings.push(warning);
  };
  process.on("warning", onWarning);
  try {
    await runtime.notifyTrajectory(reader.sourceId);
    await runtime.drain();
    expect((await runtime.store.read()).cursors[reader.sourceId]).toEqual({
      completedUnit: 1,
      scheduledUnit: 1,
      byteOffset: 3,
    });
    await expect.poll(() => warnings.length).toBe(2);
  } finally {
    process.off("warning", onWarning);
    await runtime.scheduler.abort();
  }
});

it("keeps the scheduler stopped when an in-flight notification returns after abort", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const { workspaceRoot } = workspace;
  const source = await createTestTrajectoryReader({
    workspaceRoot,
    records: [{}],
  });
  const entered = deferred();
  const release = deferred();
  class PausedReader extends JsonlTrajectoryReader {
    override async getLatestUnit() {
      entered.resolve();
      await release.promise;
      return super.getLatestUnit();
    }
  }
  const reader = new PausedReader(source.sourceId, source.filename, () => null);
  const runtime = await ArmRuntime.create({
    workspaceRoot,
    stateRoot: workspaceRoot,
  });
  runtime.registerReader(reader);
  const notification = runtime.notifyTrajectory(reader.sourceId);
  try {
    await Promise.race([entered.promise, notification]);
    await runtime.scheduler.abort();
  } finally {
    release.resolve();
    await notification;
  }
  await runtime.closeReaders();
  await expect(
    runtime.notifyTrajectory(reader.sourceId),
  ).resolves.toBeUndefined();
  expect(runtime.scheduler.busy).toBe(false);
  expect((await runtime.store.read()).cursors).toEqual({});
});

it.skipIf(process.env.ARM_REAL_LLM_TEST !== "1")(
  "resumes bounded JSONL batches and retries handoff persistence after a state file error",
  async () => {
    const workspace = await createTempWorkspace();
    workspaces.push(workspace);
    const { workspaceRoot } = workspace;
    const source = await createTestTrajectoryReader({
      workspaceRoot,
      records: [{}],
    });
    const preloadedConfig = ArmConfigSchema.parse(
      await loadArmConfigOverrides({ stateRoot: resolveStateRoot() }),
    );
    const sdk = new AiSdkMemorizerRunner(preloadedConfig);
    const batchInputs: Parameters<MemorizerRunner["runBatch"]>[0][] = [];
    const cursors: unknown[] = [];
    let handoffs = 0;
    const runtime = await ArmRuntime.create({
      workspaceRoot,
      preloadedConfig,
      runner: {
        async runBatch(input, tools) {
          if (input.purpose === "batch") {
            batchInputs.push(input);
            cursors.push((await runtime.store.read()).cursors[source.sourceId]);
          }
          const result = await sdk.runBatch(input, tools);
          if (input.purpose === "handoff" && ++handoffs === 1) {
            const state = path.join(runtime.store.directory, "state.json");
            await rename(
              state,
              path.join(runtime.store.directory, "state.backup.json"),
            );
            await mkdir(state);
          }
          return result;
        },
      },
    });
    runtime.registerReader(source);
    await runtime.notifyTrajectory(source.sourceId);
    await runtime.drain(5000);
    const records = [
      {
        role: "user",
        text: "Line for a batching verification with no durable facts. 验证".repeat(
          1400,
        ),
      },
      ...Array.from({ length: 205 }, () => ({
        role: "assistant",
        text: "No durable information for project memory. 测试",
      })),
      {},
    ];
    const suffix = records
      .map((record) => `${JSON.stringify(record)}\n`)
      .join("");
    await appendFile(source.filename, suffix);
    await runtime.notifyTrajectory(source.sourceId);
    const state = path.join(runtime.store.directory, "state.json");
    const backup = path.join(runtime.store.directory, "state.backup.json");
    try {
      await expect(runtime.drain(90_000)).rejects.toMatchObject({
        code: "EISDIR",
      });
    } finally {
      await rmdir(state);
      await rename(backup, state);
    }
    expect((await runtime.store.read()).handoffSummary).toBeUndefined();
    await runtime.drain(90_000);
    await runtime.drain(90_000);
    expect(handoffs).toBe(2);
    expect((await runtime.store.read()).handoffSummary?.text).toBeTruthy();
    expect(batchInputs).toHaveLength(3);
    expect(cursors).toEqual([
      { completedUnit: 1, scheduledUnit: 208, byteOffset: 3 },
      { completedUnit: 101, scheduledUnit: 208 },
      { completedUnit: 201, scheduledUnit: 208 },
    ]);
    const units = batchInputs.flatMap(({ messages }) => {
      const message = messages.findLast(({ role }) => role === "user");
      if (!Array.isArray(message?.content)) return [];
      return message.content.flatMap((part) => {
        const unit =
          part.type === "text"
            ? /^Unit (\d+) /u.exec(part.text)?.[1]
            : undefined;
        return unit ? [Number(unit)] : [];
      });
    });
    expect(units).toEqual(Array.from({ length: 206 }, (_, index) => index + 2));
    expect((await runtime.store.read()).cursors[source.sourceId]).toEqual({
      completedUnit: 208,
      scheduledUnit: 208,
      byteOffset: 3 + Buffer.byteLength(suffix),
    });
  },
  120_000,
);

it("processes a newer notification after the active batch encounters malformed JSONL", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const { workspaceRoot } = workspace;
  const source = await createTestTrajectoryReader({
    workspaceRoot,
    records: [{}],
  });
  const entered = deferred();
  const release = deferred();
  class PausedReader extends JsonlTrajectoryReader {
    override async readSince(afterUnit: number, byteOffset?: number) {
      entered.resolve();
      await release.promise;
      try {
        return await super.readSince(afterUnit, byteOffset);
      } catch (cause) {
        if (cause instanceof SyntaxError)
          await writeFile(this.filename, "{}\n{}\n");
        throw cause;
      }
    }
  }
  const reader = new PausedReader(source.sourceId, source.filename, () => null);
  const runtime = await ArmRuntime.create({
    workspaceRoot,
    stateRoot: workspaceRoot,
  });
  runtime.registerReader(reader);
  await runtime.notifyTrajectory(reader.sourceId);
  try {
    await entered.promise;
    await appendFile(reader.filename, "{x\n");
    await runtime.notifyTrajectory(reader.sourceId);
  } finally {
    release.resolve();
  }
  await expect.poll(() => runtime.scheduler.busy).toBe(false);
  expect((await runtime.store.read()).cursors[reader.sourceId]).toEqual({
    completedUnit: 2,
    scheduledUnit: 2,
    byteOffset: 6,
  });
  expect(
    (await runtime.telemetry())
      .filter(({ event }) => event === "batch")
      .map(({ outcome }) => outcome),
  ).toEqual(["failed", "ok"]);
});

it("keeps the active and queued batches running after a drain times out", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [{}],
  });
  const queued = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    filename: "queued.jsonl",
    records: [{}],
  });
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
  });
  runtime.registerReader(reader);
  runtime.registerReader(queued);
  const lock = await new WriterLock(
    path.join(runtime.store.directory, "batch.lock"),
  ).acquire();
  try {
    await runtime.notifyTrajectory(reader.sourceId);
    await runtime.notifyTrajectory(queued.sourceId);
    await expect(runtime.drain(100)).rejects.toThrow(
      "Timed out draining ARM scheduler",
    );
    expect(
      (await runtime.store.read()).cursors[reader.sourceId]?.completedUnit,
    ).toBe(0);
  } finally {
    await lock();
  }
  await expect.poll(() => runtime.scheduler.busy).toBe(false);
  const { cursors } = await runtime.store.read();
  expect(cursors[reader.sourceId]?.completedUnit).toBe(1);
  expect(cursors[queued.sourceId]?.completedUnit).toBe(1);
});

it("retries a failed source after its trajectory is repaired and drain is called again", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [{}],
  });
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
  });
  runtime.registerReader(reader);
  const lock = await new WriterLock(
    path.join(runtime.store.directory, "batch.lock"),
  ).acquire();
  try {
    await runtime.notifyTrajectory(reader.sourceId);
    await writeFile(reader.filename, "{\n");
  } finally {
    await lock();
  }
  await expect.poll(() => runtime.scheduler.busy).toBe(false);
  expect(await runtime.telemetry()).toContainEqual(
    expect.objectContaining({ event: "batch", outcome: "failed" }),
  );
  await writeFile(reader.filename, "{}\n");
  await runtime.drain();
  expect(
    (await runtime.store.read()).cursors[reader.sourceId]?.completedUnit,
  ).toBe(1);
});

it("discards exhausted verification edits and lets another source drain", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [{ role: "user", text: "first" }],
  });
  const empty = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    filename: "filtered.jsonl",
    records: [{}],
  });
  const runner = new ScriptedMemorizerRunner([
    async (_input, available) => {
      await patchMemory(required(available), ".arm/memories.md", (content) =>
        content.replace(
          "## Episodic\n",
          "## Episodic\n\nUnverified (transcript.jsonl:L99) ^e1\n",
        ),
      );
      return reply();
    },
  ]);
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
    config: { maxVerificationRetries: 0 },
    runner,
  });
  runtime.registerReader(reader);
  runtime.registerReader(empty);
  await runtime.notifyTrajectory(reader.sourceId);
  await runtime.notifyTrajectory(empty.sourceId);
  await expect.poll(() => runtime.scheduler.busy).toBe(false);
  expect(await readFile(runtime.vault.activeFilename, "utf8")).not.toContain(
    "Unverified",
  );
  const state = await runtime.status();
  expect(state.committedVersion).toBe(0);
  expect(state.diagnostics).toMatchObject({
    hookEventsSeen: 2,
    lastBatchOutcome: "ok",
  });
  expect(state.cursors[reader.sourceId]).toMatchObject({
    completedUnit: 0,
    scheduledUnit: 1,
  });
  expect(state.cursors[empty.sourceId]).toMatchObject({
    completedUnit: 1,
    scheduledUnit: 1,
  });
  const batches = (await runtime.telemetry()).filter(
    ({ event }) => event === "batch",
  );
  expect(batches).toMatchObject([
    {
      outcome: "rejected",
      verificationRejectCount: 1,
      retryCount: 0,
      error: expect.stringContaining("BROKEN_TRAJECTORY_REF"),
    },
    { outcome: "ok" },
  ]);
});
afterEach(async () => {
  await Promise.all(
    workspaces.splice(0).map((workspace) => workspace.cleanup()),
  );
});

function reply(text = ""): MemorizerRunResult {
  return {
    text,
    messages: [{ role: "assistant", content: text || "Processed" }],
    usage: { input: 5, output: 3, cachedInput: 2, reasoning: 1 },
  };
}

function required(tools: MemorizerTools | undefined): MemorizerTools {
  if (!tools) throw new Error("Batch tools unavailable");
  return tools;
}

it.each(["initial batch", "verification retry"])(
  "supports explicit cancellation during the %s",
  async (phase) => {
    const workspace = await createTempWorkspace();
    workspaces.push(workspace);
    const reader = await createTestTrajectoryReader({
      workspaceRoot: workspace.workspaceRoot,
      records: [{ role: "user", text: "Use the real trajectory" }],
    });
    const entered = deferred();
    const cancelled = deferred();
    const stalled: ConstructorParameters<
      typeof ScriptedMemorizerRunner
    >[0][number] = async (input) => {
      if (!input.abortSignal)
        throw new Error("Missing batch cancellation signal");
      entered.resolve();
      try {
        await delay(10_000, undefined, { signal: input.abortSignal });
        throw new Error("Expected batch cancellation");
      } catch (cause) {
        if (input.abortSignal.aborted) cancelled.resolve();
        throw cause;
      }
    };
    const runner = new ScriptedMemorizerRunner([
      ...(phase === "verification retry"
        ? [
            async (_input: unknown, available: MemorizerTools | undefined) => {
              await patchMemory(
                required(available),
                ".arm/memories.md",
                (content) => `${content}\nUnverified ^s1\n`,
              );
              return reply();
            },
          ]
        : []),
      stalled,
      async () => reply(),
      async () => reply("Recovered"),
    ]);
    const runtime = await ArmRuntime.create({
      workspaceRoot: workspace.workspaceRoot,
      stateRoot: workspace.workspaceRoot,
      runner,
    });
    const committed = await readFile(runtime.vault.activeFilename, "utf8");
    runtime.registerReader(reader);
    await runtime.notifyTrajectory(reader.sourceId);
    await entered.promise;
    runtime.scheduler.abort();
    await cancelled.promise;
    await expect.poll(async () => (await runtime.status()).busy).toBe(false);
    expect(await readFile(runtime.vault.activeFilename, "utf8")).toBe(
      committed,
    );
    expect((await runtime.status()).cursors[reader.sourceId]).toMatchObject({
      completedUnit: 0,
      scheduledUnit: 1,
    });
    const restarted = await ArmRuntime.create({
      workspaceRoot: workspace.workspaceRoot,
      stateRoot: workspace.workspaceRoot,
      runner,
    });
    restarted.registerReader(reader);
    await restarted.drain();
    expect((await restarted.status()).cursors[reader.sourceId]).toMatchObject({
      completedUnit: 1,
    });
  },
);

it("restores committed memory if appending the semantic changelog fails", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [{ role: "user", text: "prefer blue" }],
  });
  const runner = new ScriptedMemorizerRunner([
    async (_input, available) => {
      await patchMemory(required(available), ".arm/memories.md", (content) =>
        content.replace(
          "## Episodic\n",
          "## Episodic\n\nPicked blue (transcript.jsonl:L1) ^e1\n",
        ),
      );
      return reply();
    },
  ]);
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
    runner,
  });
  const committed = await readFile(runtime.vault.activeFilename, "utf8");
  await mkdir(path.join(runtime.store.directory, "semantic-changelog.jsonl"));
  runtime.registerReader(reader);
  await runtime.notifyTrajectory(reader.sourceId);
  await expect(runtime.drain()).rejects.toThrow(
    "ARM scheduler has failed batches",
  );
  expect(await readFile(runtime.vault.activeFilename, "utf8")).toBe(committed);
  expect(await runtime.status()).toMatchObject({
    committedVersion: 0,
    cursors: {
      [reader.sourceId]: {
        completedUnit: 0,
        scheduledUnit: 1,
      },
    },
  });
});

async function patchMemory(
  tools: MemorizerTools,
  filename: string,
  edit: (current: string) => string,
) {
  const value = await tools.read_file({ path: filename });
  if (value.type !== "text") throw new Error("Expected Markdown");
  const content = `${value.text.replace(/^\d+: /gmu, "")}\n`;
  const patch = structuredPatch(
    "memories.md",
    "memories.md",
    content,
    edit(content),
  );
  tools.apply_patch({ mode: "patch", hunks: patch.hunks });
}

it("repairs a rejected staged diff in the same conversation and synchronizes status across rollover", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const asset = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(path.join(workspace.workspaceRoot, "pixel.png"), asset);
  const filename = path.join(workspace.workspaceRoot, "transcript.jsonl");
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [{ role: "user", text: "prefer blue" }],
  });
  const runner = new ScriptedMemorizerRunner([
    async (_input, available) => {
      const tools = required(available);
      expect(await tools.glob({ pattern: "*.png" })).toEqual(["pixel.png"]);
      expect(await tools.read_file({ path: "pixel.png" })).toEqual({
        type: "image",
        data: asset,
        mediaType: "image/png",
      });
      expect(
        await tools.grep({ pattern: "prefer blue", path: "transcript.jsonl" }),
      ).toMatchObject([{ line: 1 }]);
      await expect(tools.read_file({ path: "../outside" })).rejects.toThrow(
        RangeError,
      );
      await patchMemory(tools, ".arm/memories.md", (content) =>
        content
          .replace(
            "## Episodic\n",
            "## Episodic\n\nSaw ![[pixel.png]] (transcript.jsonl:L99) ^e1\n",
          )
          .replace(
            "## Semantic\n",
            "## Semantic\n\nPrefers blue （来源：[[#^e1]]） ^s1\n",
          ),
      );
      return reply("Patch staged");
    },
    async (input, available) => {
      expect(JSON.stringify(input.messages)).toContain("BROKEN_TRAJECTORY_REF");
      expect(JSON.stringify(input.messages)).toContain("Patch staged");
      expect(
        await readFile(workspace.vault.activeFilename, "utf8"),
      ).not.toContain("Saw");
      await patchMemory(required(available), ".arm/memories.md", (content) =>
        content.replace(":L99", ":L1"),
      );
      return reply();
    },
    async (input) => {
      expect(input.purpose).toBe("handoff");
      return reply("Focus on blue.");
    },
    async (_input, available) => {
      await patchMemory(required(available), ".arm/memories.md", (content) =>
        content.replace("Prefers blue", "~~Prefers blue~~ [stale]"),
      );
      return reply();
    },
    async () => reply("Preference needs review."),
    async (_input, available) => {
      await required(available).apply_patch({
        targetFile: "memories.md",
        mode: "rollover",
        rollover: { archiveIndex: "Earlier preference." },
      });
      return reply();
    },
    async () => reply("Archived the earlier preference."),
  ]);
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
    runner,
  });
  runtime.registerReader(reader);
  await runtime.notifyTrajectory(reader.sourceId);
  await runtime.drain();
  expect(await runtime.status()).toMatchObject({
    committedVersion: 1,
    handoffSummary: { text: "Focus on blue." },
  });
  expect(await runtime.pullDelta("test", "session")).toContain("Prefers blue");
  expect(await runtime.pullDelta("test", "session")).toBeNull();
  for (const text of ["check preference", "archive now"]) {
    await appendFile(filename, `${JSON.stringify({ role: "user", text })}\n`);
    await runtime.notifyTrajectory(reader.sourceId);
    await runtime.drain();
  }
  expect(await runtime.pullDelta("test", "session")).toContain("[stale]");
  expect(await runtime.pullDelta("test", "new-session")).toBeNull();
  expect(
    await readFile(
      path.join(workspace.vault.memoryDirectory, "memories_001.md"),
      "utf8",
    ),
  ).toContain("status: archived");
  expect(await runtime.telemetry()).toContainEqual(
    expect.objectContaining({
      event: "batch",
      verificationPassCount: 1,
      verificationRejectCount: 1,
      retryCount: 1,
      tokens: { input: 10, output: 6, cachedInput: 4, reasoning: 2 },
    }),
  );
});

it("coalesces concurrent notifications and fast-forwards filtered trajectory lines", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [{ role: "user", text: "first" }],
  });
  const entered = deferred();
  const proceed = deferred();
  const runner = new ScriptedMemorizerRunner([
    async () => {
      entered.resolve();
      await proceed.promise;
      return reply();
    },
    async (input) => {
      expect(JSON.stringify(input.messages)).toContain("third");
      return reply();
    },
    async () => reply("done"),
  ]);
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
    runner,
  });
  runtime.registerReader(reader);
  await runtime.notifyTrajectory(reader.sourceId);
  await entered.promise;
  try {
    for (const text of ["second", "third"]) {
      await appendFile(
        reader.filename,
        `${JSON.stringify({ role: "user", text })}\n`,
      );
      await runtime.notifyTrajectory(reader.sourceId);
    }
  } finally {
    proceed.resolve();
  }
  await runtime.drain();
  await appendFile(reader.filename, "{}\n");
  await runtime.notifyTrajectory(reader.sourceId);
  while ((await runtime.status()).busy)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(runner.calls).toBe(3);
  expect((await runtime.status()).cursors[reader.sourceId]).toMatchObject({
    completedUnit: 4,
    scheduledUnit: 4,
    byteOffset: (await readFile(reader.filename)).length,
  });
});

it("records real sourceId in frontmatter and populates diagnostics across fresh and active workspaces", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const uuidSource = "019d5717-d77d-7d51-a210-189524c60187";
  const filename = path.join(workspace.workspaceRoot, "codex-rollout.jsonl");
  await writeFile(
    filename,
    `${JSON.stringify({ role: "user", text: "Remember dark mode" })}\n`,
  );
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    sourceId: uuidSource,
    filename: "codex-rollout.jsonl",
    records: [{ role: "user", text: "Remember dark mode" }],
  });
  const runner = new ScriptedMemorizerRunner([
    async (_input, available) => {
      await patchMemory(required(available), ".arm/memories.md", (content) =>
        content
          .replace(
            "## Episodic\n",
            `## Episodic\n\nUser enabled dark mode (${uuidSource}:L1) ^e1\n`,
          )
          .replace(
            "## Semantic\n",
            "## Semantic\n\nUser prefers dark mode （来源：[[#^e1]]） ^s1\n",
          ),
      );
      return reply("saved");
    },
    async () => reply("handoff"),
  ]);
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
    runner,
  });
  runtime.registerReader(reader);
  const initialStatus = await runtime.status();
  expect(initialStatus.diagnostics).toMatchObject({
    hookEventsSeen: 0,
    hint: expect.stringContaining("No host hook events received yet"),
  });

  await runtime.notifyTrajectory(uuidSource);
  await runtime.drain();
  expect(await runtime.pullDelta("codex", "s1")).toContain("dark mode");

  const committed = await readFile(runtime.vault.activeFilename, "utf8");
  expect(committed).toContain(uuidSource);
  expect(committed).not.toContain("transcript.jsonl");

  const updatedStatus = await runtime.status();
  expect(updatedStatus.diagnostics).toMatchObject({
    hookEventsSeen: 2,
    lastBatchOutcome: "ok",
  });
  expect(updatedStatus.diagnostics.lastNotifyAt).toBeDefined();
  expect(updatedStatus.diagnostics.lastPullAt).toBeDefined();
  expect(updatedStatus.diagnostics.lastBatchAt).toBeDefined();
  expect(updatedStatus.diagnostics.hint).toBeUndefined();
});
