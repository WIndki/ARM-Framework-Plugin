import { writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempWorkspace, createTestTrajectoryReader } from "@/testing";
import type { MemorySnapshot } from "@/vault/obsidian-vault";
import { StagedMemoryTransaction } from "@/vault/staged-memory-transaction";
import { ProvenanceVerifier } from "@/verifier/provenance-verifier";

const workspaces: Array<{ cleanup(): Promise<void> }> = [];
const baseline = [
  "---",
  "version: 0",
  "status: active",
  "trajectory: transcript.jsonl",
  "---",
  "",
  "## Episodic",
  "",
  "The user selected blue (transcript.jsonl:L1) ^e1",
  "",
  "## Semantic",
  "",
  "The user prefers blue (来源：[[#^e1]]) ^s1",
  "",
].join("\n");

async function setup(options: { archive?: boolean } = {}) {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  await workspace.vault.initialize();
  await writeFile(workspace.vault.activeFilename, baseline, "utf8");
  const reader = await createTestTrajectoryReader({
    workspaceRoot: workspace.workspaceRoot,
    records: [
      { role: "user", text: "I prefer blue" },
      { role: "assistant", text: "I will remember blue" },
      { role: "user", text: "I prefer green now" },
    ],
  });
  if (options.archive) {
    const filename = path.join(
      workspace.vault.memoryDirectory,
      "memories_001.md",
    );
    await writeFile(
      filename,
      [
        "---",
        "version: 0",
        "status: archived",
        "trajectory: transcript.jsonl",
        "---",
        "",
        "## Episodic",
        "",
        "## Semantic",
        "",
      ].join("\n"),
      "utf8",
    );
  }
  const committed = await workspace.vault.readSnapshot();
  const verifier = new ProvenanceVerifier(workspace.vault);
  return { workspace, reader, committed, verifier };
}

function appendEpisodic(
  content: string,
  entry = "The user updated the color (transcript.jsonl:L3) ^e2",
): string {
  return content.replace("## Episodic\n\n", "## Episodic\n\n" + entry + "\n\n");
}

function appendSemantic(
  content: string,
  entry = "The user now prefers green (来源：[[#^e2]]) ^s2",
): string {
  return content.replace("## Semantic\n\n", "## Semantic\n\n" + entry + "\n\n");
}

function stagedSnapshot(
  committed: MemorySnapshot,
  activeContent: string,
): MemorySnapshot {
  return { ...committed, activeContent };
}

async function errorsFor(
  context: Awaited<ReturnType<typeof setup>>,
  snapshot: MemorySnapshot,
) {
  const result = await context.verifier.verify(context.committed, snapshot, [
    context.reader,
  ]);
  return result.valid ? [] : result.errors.map((item) => item.code);
}

afterEach(async () => {
  await Promise.all(
    workspaces.splice(0).map((workspace) => workspace.cleanup()),
  );
});

describe("ProvenanceVerifier", () => {
  it("accepts a grounded incremental episodic and semantic update", async () => {
    const context = await setup();
    const content = appendSemantic(
      appendEpisodic(context.committed.activeContent),
    );
    const result = await context.verifier.verify(
      context.committed,
      stagedSnapshot(context.committed, content),
      [context.reader],
    );
    expect(result.valid).toBe(true);
    if (result.valid)
      expect(result.semanticChanges.map((change) => change.id)).toEqual(["s2"]);
  });

  it("rejects invalid frontmatter and manually jumped versions", async () => {
    const context = await setup();
    const invalid = context.committed.activeContent.replace(
      "version: 0",
      "version: 9",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, invalid)),
    ).toContain("INVALID_FRONTMATTER");
  });

  it("rejects changes to committed Episodic and Semantic fact content", async () => {
    const context = await setup();
    const changedEpisodic = context.committed.activeContent.replace(
      "selected blue",
      "selected red",
    );
    expect(
      await errorsFor(
        context,
        stagedSnapshot(context.committed, changedEpisodic),
      ),
    ).toContain("EPISODIC_MUTATION_FORBIDDEN");
    const changedSemantic = context.committed.activeContent.replace(
      "prefers blue",
      "prefers red",
    );
    expect(
      await errorsFor(
        context,
        stagedSnapshot(context.committed, changedSemantic),
      ),
    ).toContain("SEMANTIC_MUTATION_FORBIDDEN");
  });

  it("rejects deleted semantic blocks and repeated or nonmonotonic identifiers", async () => {
    const context = await setup();
    const deleted = context.committed.activeContent.replace(
      "The user prefers blue (来源：[[#^e1]]) ^s1\n",
      "",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, deleted)),
    ).toContain("SEMANTIC_DELETION_FORBIDDEN");
    const repeated = appendEpisodic(
      context.committed.activeContent,
      "Another claim (transcript.jsonl:L2) ^e1",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, repeated)),
    ).toContain("DUPLICATE_BLOCK_ID");
    const skipped = appendEpisodic(
      context.committed.activeContent,
      "Another claim (transcript.jsonl:L2) ^e0",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, skipped)),
    ).toContain("MALFORMED_SECTION_STRUCTURE");
  });

  it("rejects missing sources, invalid line ranges, broken anchors and missing assets", async () => {
    const context = await setup();
    const missingRef = appendEpisodic(
      context.committed.activeContent,
      "Action with no trajectory source ^e2",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, missingRef)),
    ).toContain("MISSING_TRAJECTORY_REF");
    const noReader = appendEpisodic(
      context.committed.activeContent,
      "Action (other.jsonl:L2) ^e2",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, noReader)),
    ).toContain("MISSING_TRAJECTORY_REF");
    const brokenLine = appendEpisodic(
      context.committed.activeContent,
      "Action (transcript.jsonl:L99) ^e2",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, brokenLine)),
    ).toContain("BROKEN_TRAJECTORY_REF");
    const brokenAnchor = appendEpisodic(
      context.committed.activeContent,
      "Action [[#^e99]] (transcript.jsonl:L2) ^e2",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, brokenAnchor)),
    ).toContain("BROKEN_ANCHOR_REF");
    const missingAsset = appendEpisodic(
      context.committed.activeContent,
      "Action ![[missing.png]] (transcript.jsonl:L2) ^e2",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, missingAsset)),
    ).toContain("MISSING_ASSET_FILE");
  });

  it("requires provenance on new semantic facts and valid section structure", async () => {
    const context = await setup();
    const ungrounded = appendSemantic(
      context.committed.activeContent,
      "The user likes green ^s2",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, ungrounded)),
    ).toContain("UNGROUNDED_SEMANTIC_ENTRY");
    const malformed = context.committed.activeContent.replace(
      "## Semantic",
      "## Notes",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, malformed)),
    ).toContain("MALFORMED_SECTION_STRUCTURE");
  });

  it("allows status revisions that retain semantic content and source anchors", async () => {
    const context = await setup();
    const revised = context.committed.activeContent.replace(
      "The user prefers blue (来源：[[#^e1]]) ^s1",
      "~~The user prefers blue~~ [stale]（来源：[[#^e1]]） ^s1",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, revised)),
    ).toEqual([]);
    const changedSource = revised.replace("[[#^e1]]", "[[#^e99]]");
    expect(
      await errorsFor(
        context,
        stagedSnapshot(context.committed, changedSource),
      ),
    ).toContain("SEMANTIC_MUTATION_FORBIDDEN");
    const contradicted = context.committed.activeContent.replace(
      "The user prefers blue (来源：[[#^e1]]) ^s1",
      "~~The user prefers blue~~ [contradicted: 见 [[#^s1]]]（来源：[[#^e1]]） ^s1",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, contradicted)),
    ).toEqual([]);
  });

  it("rejects any mutation of a committed archived file", async () => {
    const context = await setup({ archive: true });
    const filename = "memories_001.md";
    const changedArchive = context.committed.archives[filename]?.replace(
      "status: archived",
      "status: active",
    );
    const staged = {
      ...context.committed,
      archives: {
        ...context.committed.archives,
        [filename]: changedArchive as string,
      },
    };
    expect(await errorsFor(context, staged)).toContain("ARCHIVE_IMMUTABLE");
  });

  it("verifies a rollover archive and its carried semantic links as one snapshot", async () => {
    const context = await setup();
    const transaction = new StagedMemoryTransaction(
      context.workspace.vault,
      context.committed,
    );
    const staged = await transaction.applyPatch({
      targetFile: "memories.md",
      mode: "rollover",
      rollover: {
        archiveIndex:
          "Earlier actions and the blue preference are recorded in this archive.",
        episodicEntries: [
          "The user changed the color choice (transcript.jsonl:L3) ^e2",
        ],
      },
    });
    const result = await context.verifier.verify(context.committed, staged, [
      context.reader,
    ]);
    expect(result.valid).toBe(true);
    if (result.valid) expect(result.semanticChanges).toEqual([]);
    else expect(result.errors).toEqual([]);
  });

  it("resolves asset fragments and aliases while ignoring heading links", async () => {
    const context = await setup();
    await writeFile(
      path.join(context.workspace.workspaceRoot, "asset.png"),
      "asset",
    );
    await writeFile(
      path.join(context.workspace.workspaceRoot, "notes.md"),
      "# Section",
    );
    const entry =
      "Action [[#heading]] [[notes.md#section]] [[asset.png#fragment]] [[asset.png|image]] (transcript.jsonl:L2) ^e2";
    const result = await errorsFor(
      context,
      stagedSnapshot(
        context.committed,
        appendEpisodic(context.committed.activeContent, entry),
      ),
    );
    expect(result).not.toContain("MISSING_ASSET_FILE");
    expect(result).not.toContain("BROKEN_ANCHOR_REF");
  });

  it("validates zero and reversed trajectory line ranges", async () => {
    const context = await setup();
    for (const reference of [
      "transcript.jsonl:L0",
      "transcript.jsonl:L10-L5",
    ]) {
      const entry = "Action (" + reference + ") ^e2";
      expect(
        await errorsFor(
          context,
          stagedSnapshot(
            context.committed,
            appendEpisodic(context.committed.activeContent, entry),
          ),
        ),
      ).toContain("BROKEN_TRAJECTORY_REF");
    }
  });

  it("rejects zero identifiers and multiple anchors in one paragraph", async () => {
    const context = await setup();
    const episodicZero = appendEpisodic(
      context.committed.activeContent,
      "Action (transcript.jsonl:L2) ^e0",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, episodicZero)),
    ).toContain("MALFORMED_SECTION_STRUCTURE");
    const semanticZero = appendSemantic(
      context.committed.activeContent,
      "The user likes green (来源：[[#^e1]]) ^s0",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, semanticZero)),
    ).toContain("MALFORMED_SECTION_STRUCTURE");
    const merged = appendEpisodic(
      context.committed.activeContent,
      "Action (transcript.jsonl:L2) ^e2 and another ^e3",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, merged)),
    ).toContain("MALFORMED_SECTION_STRUCTURE");
    const thematicBreak = appendEpisodic(
      context.committed.activeContent,
      "---",
    );
    expect(
      await errorsFor(
        context,
        stagedSnapshot(context.committed, thematicBreak),
      ),
    ).toContain("MALFORMED_SECTION_STRUCTURE");
  });

  it("ignores wikilinks and trajectory-looking text inside inline code", async () => {
    const context = await setup();
    const tick = String.fromCharCode(96);
    const entry =
      "Action " +
      tick +
      "[[missing.png]] (other.jsonl:L99)" +
      tick +
      " (transcript.jsonl:L2) ^e2";
    const errors = await errorsFor(
      context,
      stagedSnapshot(
        context.committed,
        appendEpisodic(context.committed.activeContent, entry),
      ),
    );
    expect(errors).not.toContain("MISSING_ASSET_FILE");
    expect(errors).not.toContain("MISSING_TRAJECTORY_REF");
  });

  it("rejects prose added to the Semantic source label during a status revision", async () => {
    const context = await setup();
    const revised = context.committed.activeContent.replace(
      "The user prefers blue (来源：[[#^e1]]) ^s1",
      "~~The user prefers blue~~ [stale]（来源：[[#^e1]]） ^s1",
    );
    const injected = revised.replace(
      "来源：[[#^e1]]",
      "来源：[[#^e1]] injected prose",
    );
    expect(
      await errorsFor(context, stagedSnapshot(context.committed, injected)),
    ).toContain("SEMANTIC_MUTATION_FORBIDDEN");
  });

  it("rejects a tampered created archive during rollover", async () => {
    const context = await setup();
    const transaction = new StagedMemoryTransaction(
      context.workspace.vault,
      context.committed,
    );
    const staged = await transaction.applyPatch({
      targetFile: "memories.md",
      mode: "rollover",
      rollover: { archiveIndex: "Earlier facts are archived." },
    });
    const archive = staged.createdArchive;
    expect(archive).toBeDefined();
    if (!archive) throw new Error("Rollover did not create an archive");
    const tampered = {
      ...staged,
      createdArchive: {
        ...archive,
        content: archive.content.replace("selected blue", "selected red"),
      },
    };
    expect(await errorsFor(context, tampered)).toContain("ARCHIVE_IMMUTABLE");
    const invalidMetadata = {
      ...staged,
      createdArchive: {
        ...archive,
        content: archive.content.replace("status: archived", "status: active"),
      },
    };
    expect(await errorsFor(context, invalidMetadata)).toContain(
      "INVALID_FRONTMATTER",
    );
  });

  it("includes exact registered source IDs in MISSING_TRAJECTORY_REF messages", async () => {
    const context = await setup();
    const badSource = appendEpisodic(
      context.committed.activeContent,
      "Wrong prefix (missing.jsonl:L1) ^e2",
    );
    const result = await context.verifier.verify(
      context.committed,
      stagedSnapshot(context.committed, badSource),
      [context.reader],
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          code: "MISSING_TRAJECTORY_REF",
          message: expect.stringContaining(context.reader.sourceId),
        }),
      );
    }
  });
});
