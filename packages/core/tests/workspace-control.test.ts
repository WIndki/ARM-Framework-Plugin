import { Buffer } from "node:buffer";
import { rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ArmRuntime } from "@/runtime/arm-runtime";
import { ArmDaemonClient } from "@/runtime/daemon-client";
import {
  drainWorkspace,
  verifyWorkspaceReadonly,
} from "@/runtime/workspace-control";
import {
  createTempWorkspace,
  createTestTrajectoryReader,
  type TempWorkspace,
} from "@/testing";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import type { TrajectoryRef } from "@/types/domain";

let workspace: TempWorkspace;
beforeEach(async () => {
  workspace = await createTempWorkspace();
});
afterEach(async () => workspace.cleanup());

function scope() {
  return {
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: workspace.workspaceRoot,
  };
}

async function writeMemory(episodic: string, semantic = "") {
  await workspace.vault.initialize("transcript.jsonl");
  await writeFile(
    workspace.vault.activeFilename,
    [
      "---",
      "version: 0",
      "status: active",
      "trajectory: transcript.jsonl",
      "---",
      "",
      "## Episodic",
      "",
      episodic,
      "",
      "## Semantic",
      "",
      semantic,
      "",
    ].join("\n"),
  );
}

it("detects a referenced image deleted after the memory was written", async () => {
  const image = path.join(workspace.workspaceRoot, "pixel.png");
  await writeFile(
    image,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await writeMemory("Saw ![[pixel.png]] (transcript.jsonl:L1) ^e1");
  await expect(verifyWorkspaceReadonly(scope())).resolves.toMatchObject({
    valid: true,
  });
  await rm(image);
  await expect(verifyWorkspaceReadonly(scope())).resolves.toMatchObject({
    valid: false,
    errors: [{ code: "MISSING_ASSET_FILE", blockId: "e1" }],
  });
});

it("requires every active Semantic block to cite a trajectory or an Episodic anchor", async () => {
  await writeMemory("Observed (transcript.jsonl:L1) ^e1", "Uncited fact ^s1");
  await expect(verifyWorkspaceReadonly(scope())).resolves.toMatchObject({
    valid: false,
    errors: [{ code: "UNGROUNDED_SEMANTIC_ENTRY", blockId: "s1" }],
  });
});

it("validates registered trajectory ranges and accepts valid citations offline", async () => {
  const reader = await createTestTrajectoryReader({
    ...scope(),
    records: [{ role: "user", text: "Observed" }],
  });
  await writeMemory(
    "Observed (transcript.jsonl:L1-L3) ^e1",
    "Cited fact [[#^e1]] ^s1",
  );
  const runtime = await ArmRuntime.create(scope());
  runtime.registerReader(reader);
  await expect(runtime.verify()).resolves.toMatchObject({
    valid: false,
    errors: [{ code: "BROKEN_TRAJECTORY_REF", blockId: "e1" }],
  });
  await writeMemory(
    "Observed (transcript.jsonl:L1) ^e1",
    "Cited fact [[#^e1]] ^s1",
  );
  await expect(verifyWorkspaceReadonly(scope())).resolves.toMatchObject({
    valid: true,
  });
});

it("releases the writer lock before validating trajectory references", async () => {
  const source = await createTestTrajectoryReader({
    ...scope(),
    records: [{ role: "user", text: "Observed" }],
  });
  await writeMemory("Observed (transcript.jsonl:L1) ^e1");
  const runtime = await ArmRuntime.create(scope());
  class CheckingReader extends JsonlTrajectoryReader {
    override validateRef(ref: TrajectoryRef) {
      return runtime.store.lock.run(() => super.validateRef(ref), 1000);
    }
  }
  runtime.registerReader(
    new CheckingReader(source.sourceId, source.filename, () => null),
  );
  await expect(runtime.verify()).resolves.toMatchObject({ valid: true });
});

it("accepts unique IDs in any order in a stored snapshot", async () => {
  await writeMemory(
    "Later (transcript.jsonl:L2) ^e2\n\nEarlier (transcript.jsonl:L1) ^e1",
  );
  await expect(verifyWorkspaceReadonly(scope())).resolves.toMatchObject({
    valid: true,
  });
});

it("drains an uninitialized workspace offline without creating its vault", async () => {
  await drainWorkspace(
    scope(),
    new ArmDaemonClient({ stateRoot: workspace.workspaceRoot }),
  );
  await expect(stat(workspace.vault.memoryDirectory)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("reports pending offline trajectories as an HTTP conflict", async () => {
  const runtime = await ArmRuntime.create(scope());
  await runtime.store.transaction(async (state) => {
    state.cursors["transcript.jsonl"] = { completedUnit: 1, scheduledUnit: 2 };
  });
  await expect(
    drainWorkspace(
      scope(),
      new ArmDaemonClient({ stateRoot: workspace.workspaceRoot }),
    ),
  ).rejects.toMatchObject({
    code: "PENDING_TRAJECTORIES",
    statusCode: 409,
    message: "Unfinished trajectories require notification: transcript.jsonl",
  });
});
