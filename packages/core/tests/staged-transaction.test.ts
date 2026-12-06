import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { structuredPatch } from "diff";
import { afterEach, describe, expect, it } from "vitest";
import { createTempWorkspace } from "@/testing";
import { StagedMemoryTransaction } from "@/vault/staged-memory-transaction";

const workspaces: Array<{ cleanup(): Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((current) => current.cleanup()));
});

describe("StagedMemoryTransaction", () => {
  it("requires one local diff and applies structured hunks in memory", async () => {
    const current = await createTempWorkspace();
    workspaces.push(current);
    await current.vault.initialize();
    const committed = await current.vault.readSnapshot();
    const transaction = new StagedMemoryTransaction(current.vault, committed);
    expect(() => transaction.applyPatch({ mode: "patch" })).toThrow();

    const updated = committed.activeContent.replace(
      "## Semantic",
      "## Archive Index\n\nNo archives yet.\n\n## Semantic",
    );
    const patch = structuredPatch(
      "memories.md",
      "memories.md",
      committed.activeContent,
      updated,
    );
    const staged = transaction.applyPatch({
      mode: "patch",
      hunks: patch.hunks,
    });
    expect(staged.activeContent).toBe(updated);
    expect(await readFile(current.vault.activeFilename, "utf8")).toBe(
      committed.activeContent,
    );
    expect(() =>
      transaction.applyPatch({
        mode: "rollover",
        rollover: { archiveIndex: "Earlier events" },
      }),
    ).toThrow(
      "Cannot roll over after staging patch hunks on memories.md in the same batch",
    );
  });

  it("refuses every attempt to mutate an existing archive", async () => {
    const current = await createTempWorkspace();
    workspaces.push(current);
    await current.vault.initialize();
    const archiveName = "memories_001.md";
    const archiveContent =
      "---\nversion: 0\nstatus: archived\ntrajectory: transcript.jsonl\n---\n\n## Episodic\n\n## Semantic\n";
    await writeFile(
      path.join(current.vault.memoryDirectory, archiveName),
      archiveContent,
      "utf8",
    );
    const committed = await current.vault.readSnapshot();
    const transaction = new StagedMemoryTransaction(current.vault, committed);
    const patch = structuredPatch(
      archiveName,
      archiveName,
      archiveContent,
      `${archiveContent}\n`,
    );
    expect(() =>
      transaction.applyPatch({
        targetFile: archiveName,
        mode: "patch",
        hunks: patch.hunks,
      }),
    ).toThrow(expect.objectContaining({ code: "ARCHIVE_IMMUTABLE" }));
  });

  it("stages rollover archives, carried active facts and new episodic entries", async () => {
    const current = await createTempWorkspace();
    workspaces.push(current);
    await current.vault.initialize();
    const committed = await current.vault.readSnapshot();
    const withFacts = committed.activeContent.replace(
      "## Episodic\n\n## Semantic",
      "## Episodic\n\nOriginal action (transcript.jsonl:L1) ^e1\n\n## Semantic\n\nThe user prefers tea (来源：[[#^e1]]) ^s1",
    );
    const transaction = new StagedMemoryTransaction(current.vault, {
      ...committed,
      activeContent: withFacts,
    });
    const staged = await transaction.applyPatch({
      targetFile: "memories.md",
      mode: "rollover",
      rollover: {
        archiveIndex: "The first event and tea preference are in the archive.",
        episodicEntries: ["A later action (transcript.jsonl:L2) ^e2"],
      },
    });
    expect(staged.createdArchive?.filename).toBe("memories_001.md");
    expect(staged.createdArchive?.content).toContain("status: archived");
    expect(staged.activeContent).toContain("memories_001");
    expect(staged.activeContent).toContain("[[memories_001#^e1]]");
    expect(staged.activeContent).toContain("^e2");
    expect(transaction.snapshot.archives).toEqual({});
    await current.vault.commitSnapshot(staged);
    expect(
      await readFile(
        path.join(current.vault.memoryDirectory, "memories_001.md"),
        "utf8",
      ),
    ).toBe(staged.createdArchive?.content);
    expect((await current.vault.readSnapshot()).activeContent).toBe(
      staged.activeContent,
    );
  });

  it("normalizes workspace-relative targetFile and hunk counts, and accepts unifiedDiff strings", async () => {
    const current = await createTempWorkspace();
    workspaces.push(current);
    await current.vault.initialize();
    const committed = await current.vault.readSnapshot();
    const transaction = new StagedMemoryTransaction(current.vault, committed);

    const hunksApplied = await transaction.applyPatch({
      targetFile: ".arm/memories.md",
      mode: "patch",
      hunks: [
        {
          oldStart: 7,
          oldLines: 99,
          newStart: 7,
          newLines: 99,
          lines: [
            " ## Episodic",
            " ",
            "+First event (src:L1) ^e1",
            " ## Semantic",
          ],
        },
      ],
    });
    expect(hunksApplied.activeContent).toContain("First event (src:L1) ^e1");

    const updated = hunksApplied.activeContent.replace(
      "## Semantic",
      "## Semantic\n\nFact one （来源：[[#^e1]]） ^s1",
    );
    const unifiedDiff = [
      "--- memories.md",
      "+++ memories.md",
      "@@ -8,2 +8,4 @@",
      " ",
      " ## Semantic",
      "+",
      "+Fact one （来源：[[#^e1]]） ^s1",
      "",
    ].join("\n");
    const unifiedApplied = await transaction.applyPatch({
      targetFile: "memories.md",
      mode: "patch",
      unifiedDiff,
    });
    expect(unifiedApplied.activeContent).toBe(updated);

    expect(() =>
      transaction.applyPatch({
        targetFile: "memories.md",
        mode: "patch",
        hunks: [
          {
            oldStart: 1,
            oldLines: 1,
            newStart: 1,
            newLines: 1,
            lines: [" ## NonExistentContext", "+Added"],
          },
        ],
      }),
    ).toThrow("Patch did not apply a memory change");
  });
});
