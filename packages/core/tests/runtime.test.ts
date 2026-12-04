import { Buffer } from "node:buffer";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { structuredPatch } from "diff";
import { afterEach, expect, it } from "vitest";
import type { MemorizerRunResult } from "@/memorizer/memorizer-runner";
import type { MemorizerTools } from "@/memorizer/tools";
import { ArmRuntime } from "@/runtime/arm-runtime";
import {
  createTempWorkspace,
  createTestTrajectoryReader,
  ScriptedMemorizerRunner,
  type TempWorkspace,
} from "@/testing";

const workspaces: TempWorkspace[] = [];
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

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
  await expect(runtime.drain()).rejects.toThrow(
    "ARM scheduler has failed batches",
  );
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
    inflightUnit: 0,
    scheduledUnit: 1,
  });
  expect(state.cursors[empty.sourceId]).toMatchObject({
    completedUnit: 1,
    inflightUnit: 1,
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
  "cancels a timed-out drain during the %s",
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
                (content) => content + "\nUnverified ^s1\n",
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
    await expect(runtime.drain(100)).rejects.toThrow(
      "Timed out draining ARM scheduler",
    );
    await cancelled.promise;
    await expect.poll(async () => (await runtime.status()).busy).toBe(false);
    expect(await readFile(runtime.vault.activeFilename, "utf8")).toBe(
      committed,
    );
    expect((await runtime.status()).cursors[reader.sourceId]).toMatchObject({
      completedUnit: 0,
      inflightUnit: 0,
      scheduledUnit: 1,
    });
    await runtime.drain();
    expect((await runtime.status()).cursors[reader.sourceId]).toMatchObject({
      completedUnit: 1,
      inflightUnit: 1,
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
        inflightUnit: 0,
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
  const content = value.text.replace(/^\d+: /gmu, "") + "\n";
  const patch = structuredPatch(
    "memories.md",
    "memories.md",
    content,
    edit(content),
  );
  await tools.apply_patch({ mode: "patch", targetFile: "memories.md", patch });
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
    await appendFile(filename, JSON.stringify({ role: "user", text }) + "\n");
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
        JSON.stringify({ role: "user", text }) + "\n",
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
    inflightUnit: 4,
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
