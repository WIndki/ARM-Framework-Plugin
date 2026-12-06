import { writeFile } from "node:fs/promises";
import path from "node:path";
import { structuredPatch } from "diff";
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
  return content.replace("## Episodic\n\n", `## Episodic\n\n${entry}\n\n`);
}

function appendSemantic(
  content: string,
  entry = "The user now prefers green (来源：[[#^e2]]) ^s2",
): string {
  return content.replace("## Semantic\n\n", `## Semantic\n\n${entry}\n\n`);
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
  it("rejects deleting an active semantic with a patch after rollover", async () => {
    const { workspace, committed, reader, verifier } = await setup();
    const transaction = new StagedMemoryTransaction(workspace.vault, committed);
    const rolled = transaction.applyPatch({
      mode: "rollover",
      rollover: { archiveIndex: "Earlier color choices" },
    });
    const staged = transaction.applyPatch({
      mode: "patch",
      hunks: structuredPatch(
        "memories.md",
        "memories.md",
        rolled.activeContent,
        rolled.activeContent.replace(/^The user prefers blue .*\n/mu, ""),
        undefined,
        undefined,
        { context: 2 },
      ).hunks,
    });
    await expect(
      verifier.verify(committed, staged, [reader]),
    ).resolves.toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.objectContaining({
          code: "SEMANTIC_DELETION_FORBIDDEN",
          file: "memories.md",
          blockId: "s1",
        }),
      ]),
    });
  });

  it.each([
    "[[memories#^e1|original choice]]",
    "[[memories.md#^e1|original choice]]",
    "[[ memories#^e1|original choice]]",
    "[[ memories#^e1 |original choice]]",
    "[[ #^e1 ]]",
  ])(
    "preserves %s on rollover in diff and snapshot verification",
    async (wikilink) => {
      const { workspace, verifier, reader } = await setup();
      const content = baseline
        .replace("[[#^e1]]", wikilink)
        .replace(
          "(transcript.jsonl:L1) ^e1",
          "(transcript.jsonl:L1) [[ memories.md#^s1 ]] ^e1",
        );
      await writeFile(workspace.vault.activeFilename, content);
      const committed = await workspace.vault.readSnapshot();
      const transaction = new StagedMemoryTransaction(
        workspace.vault,
        committed,
      );
      const staged = transaction.applyPatch({
        mode: "rollover",
        rollover: { archiveIndex: "Earlier color choices" },
      });
      const alias = wikilink.includes("|") ? "|original choice" : "";
      expect(staged.createdArchive?.content).toContain(
        alias ? "[[#^e1|original choice]]" : wikilink,
      );
      expect(staged.createdArchive?.content).toContain("[[#^s1]]");
      expect(staged.activeContent).toContain(`[[memories_001#^e1${alias}]]`);
      await expect(
        verifier.verify(committed, staged, [reader]),
      ).resolves.toMatchObject({ valid: true, semanticChanges: [] });
      await workspace.vault.commitSnapshot(staged);
      const snapshot = await workspace.vault.readSnapshot();
      await expect(
        verifier.verify(snapshot, snapshot, [], { mode: "snapshot" }),
      ).resolves.toMatchObject({ valid: true });
    },
  );

  it("accepts a status revision with unchanged citations after the reader retires", async () => {
    const { workspace, verifier, reader } = await setup();
    const content = baseline.replace(
      "[[#^e1]]) ^s1",
      "[[#^e1]]) (transcript.jsonl:L1) ^s1",
    );
    await writeFile(workspace.vault.activeFilename, content);
    const committed = await workspace.vault.readSnapshot();
    await expect(
      verifier.verify(committed, committed, [reader], { mode: "snapshot" }),
    ).resolves.toMatchObject({ valid: true });
    const staged = stagedSnapshot(
      committed,
      content.replace(
        "The user prefers blue",
        "~~The user prefers blue~~ [stale]",
      ),
    );
    await expect(verifier.verify(committed, staged, [])).resolves.toMatchObject(
      {
        valid: true,
        semanticChanges: [{ id: "s1", status: "stale" }],
      },
    );
  });

  it("preserves inline and fenced code examples during rollover", async () => {
    const { workspace, verifier, reader } = await setup();
    const example = "`[[ memories.md#^e1|alias]]`";
    const fence = "~~~text\n[[memories.md#^e1|fenced alias]]\n~~~";
    const content = baseline
      .replace("## Episodic", `${fence}\n\n## Episodic`)
      .replace("The user prefers blue", `The user prefers blue ${example}`)
      .replace("[[#^e1]]", "[[memories.md#^e1]]");
    await writeFile(workspace.vault.activeFilename, content);
    const committed = await workspace.vault.readSnapshot();
    const transaction = new StagedMemoryTransaction(workspace.vault, committed);
    const staged = transaction.applyPatch({
      mode: "rollover",
      rollover: { archiveIndex: "Earlier color choices" },
    });
    expect(staged.createdArchive?.content).toContain(example);
    expect(staged.createdArchive?.content).toContain(fence);
    expect(staged.createdArchive?.content).toContain("(来源：[[#^e1]])");
    expect(staged.activeContent).toContain(example);
    expect(staged.activeContent).toContain("(来源：[[memories_001#^e1]])");
    await expect(
      verifier.verify(committed, staged, [reader]),
    ).resolves.toMatchObject({ valid: true, semanticChanges: [] });
    await workspace.vault.commitSnapshot(staged);
    const snapshot = await workspace.vault.readSnapshot();
    await expect(
      verifier.verify(snapshot, snapshot, [], { mode: "snapshot" }),
    ).resolves.toMatchObject({ valid: true });
  });

  it("accepts inline code in a status note and rejects changes to code in the claim", async () => {
    const { workspace, verifier, reader } = await setup();
    const example = "`[[ memories.md#^e1|alias]]`";
    const content = baseline.replace(
      "The user prefers blue",
      `The user prefers blue ${example}`,
    );
    await writeFile(workspace.vault.activeFilename, content);
    const committed = await workspace.vault.readSnapshot();
    const revised = committed.activeContent.replace(
      `The user prefers blue ${example}`,
      `~~The user prefers blue ${example}~~ [stale: replaced by \`blue.toml\`]`,
    );
    await expect(
      verifier.verify(committed, stagedSnapshot(committed, revised), [reader]),
    ).resolves.toMatchObject({ valid: true });
    const mutated = revised.replace(example, "`[[#^e1|alias]]`");
    const result = await verifier.verify(
      committed,
      stagedSnapshot(committed, mutated),
      [reader],
    );
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        code: "SEMANTIC_MUTATION_FORBIDDEN",
        blockId: "s1",
      }),
    );
  });

  it.each([
    "src:L0",
    "src:L12-L3",
    "src:L9007199254740993",
    "src:L999999999999999999999999999",
    "src:L1-L9007199254740993",
    `src:L1-L${"9".repeat(400)}`,
    "src#session:alpha:msg:9007199254740993",
  ])("rejects %s even without a registered reader", async (reference) => {
    const { committed, verifier } = await setup();
    const staged = stagedSnapshot(
      committed,
      appendEpisodic(committed.activeContent, `Action (${reference}) ^e2`),
    );
    for (const mode of ["diff", "snapshot"] as const) {
      const result = await verifier.verify(committed, staged, [], { mode });
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          code: "BROKEN_TRAJECTORY_REF",
          file: "memories.md",
          blockId: "e2",
        }),
      );
      expect(result.errors).not.toContainEqual(
        expect.objectContaining({
          code: "MISSING_TRAJECTORY_REF",
          blockId: "e2",
        }),
      );
    }
  });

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
    const broken = {
      ...staged,
      activeContent: staged.activeContent.replace(
        "[[memories_001#^e1]]",
        "[[#^e1]]",
      ),
    };
    expect(await errorsFor(context, broken)).toContain("BROKEN_ANCHOR_REF");
  });

  it("rejects rollover when a new archive carries a broken previous archive link", async () => {
    const { workspace, reader, committed, verifier } = await setup({
      archive: true,
    });
    await writeFile(
      workspace.vault.activeFilename,
      committed.activeContent.replace(
        "status: active",
        "status: active\nprev: '[[memories_999]]'",
      ),
    );
    const brokenCommitted = await workspace.vault.readSnapshot();
    const transaction = new StagedMemoryTransaction(
      workspace.vault,
      brokenCommitted,
    );
    const staged = transaction.applyPatch({
      targetFile: "memories.md",
      mode: "rollover",
      rollover: { archiveIndex: "A new archive" },
    });
    const invalid = {
      valid: false,
      errors: expect.arrayContaining([
        expect.objectContaining({
          code: "INVALID_FRONTMATTER",
          file: "memories_002.md",
        }),
      ]),
    };
    await expect(
      verifier.verify(brokenCommitted, staged, [reader]),
    ).resolves.toMatchObject(invalid);
    await expect(
      verifier.verify(brokenCommitted, staged, [reader], { mode: "snapshot" }),
    ).resolves.toMatchObject(invalid);
  });

  it("accepts a newly committed semantic block above an older block in both modes", async () => {
    const { workspace, reader, committed, verifier } = await setup();
    const staged = stagedSnapshot(
      committed,
      appendSemantic(
        committed.activeContent,
        "Current preference (transcript.jsonl:L3) ^s2",
      ),
    );
    await expect(
      verifier.verify(committed, staged, [reader]),
    ).resolves.toMatchObject({ valid: true });
    await workspace.vault.commitSnapshot(staged);
    const snapshot = await workspace.vault.readSnapshot();
    await expect(
      verifier.verify(snapshot, snapshot, [reader], { mode: "snapshot" }),
    ).resolves.toMatchObject({ valid: true });
  });

  it("requires the previous archive link after rollover in both modes", async () => {
    const { workspace, reader, committed, verifier } = await setup();
    const transaction = new StagedMemoryTransaction(workspace.vault, committed);
    const staged = transaction.applyPatch({
      targetFile: "memories.md",
      mode: "rollover",
      rollover: { archiveIndex: "Earlier color choices" },
    });
    await workspace.vault.commitSnapshot(staged);
    const snapshot = await workspace.vault.readSnapshot();
    const unlinked = stagedSnapshot(
      snapshot,
      snapshot.activeContent.replace(/^prev:.*\n/mu, ""),
    );
    const invalid = {
      valid: false,
      errors: expect.arrayContaining([
        expect.objectContaining({
          code: "INVALID_FRONTMATTER",
          file: "memories.md",
        }),
      ]),
    };
    await expect(
      verifier.verify(snapshot, unlinked, [reader]),
    ).resolves.toMatchObject(invalid);
    await writeFile(workspace.vault.activeFilename, unlinked.activeContent);
    const stored = await workspace.vault.readSnapshot();
    const edited = stagedSnapshot(
      stored,
      stored.activeContent.replace("Earlier color choices", "Earlier choices"),
    );
    expect(edited.activeContent).not.toBe(stored.activeContent);
    await expect(
      verifier.verify(stored, edited, [reader]),
    ).resolves.toMatchObject(invalid);
    await expect(
      verifier.verify(stored, stored, [reader], { mode: "snapshot" }),
    ).resolves.toMatchObject(invalid);
  });

  it("checks snapshot inheritance and rejects duplicate IDs within archives or across unrelated files", async () => {
    const { workspace, reader, committed, verifier } = await setup();
    const transaction = new StagedMemoryTransaction(workspace.vault, committed);
    const staged = transaction.applyPatch({
      targetFile: "memories.md",
      mode: "rollover",
      rollover: { archiveIndex: "Earlier color choices" },
    });
    await workspace.vault.commitSnapshot(staged);
    const snapshot = await workspace.vault.readSnapshot();
    const verify = (current: MemorySnapshot) =>
      verifier.verify(current, current, [reader], { mode: "snapshot" });
    expect((await verify(snapshot)).valid).toBe(true);

    const archive = staged.createdArchive;
    if (!archive) throw new Error("Rollover did not create an archive");
    const filename = path.join(
      workspace.vault.memoryDirectory,
      archive.filename,
    );
    await writeFile(
      filename,
      appendSemantic(archive.content, "Repeated preference [[#^e1]] ^s1"),
    );
    expect(
      (await verify(await workspace.vault.readSnapshot())).errors,
    ).toContainEqual(
      expect.objectContaining({
        code: "DUPLICATE_BLOCK_ID",
        file: archive.filename,
        blockId: "s1",
      }),
    );

    await writeFile(filename, archive.content);
    await writeFile(
      workspace.vault.activeFilename,
      appendEpisodic(
        snapshot.activeContent.replace(
          "The user prefers blue",
          "The user prefers green",
        ),
        "Repeated observation (transcript.jsonl:L1) ^e1",
      ),
    );
    expect((await verify(await workspace.vault.readSnapshot())).errors).toEqual(
      expect.arrayContaining(
        ["e1", "s1"].map((blockId) =>
          expect.objectContaining({
            code: "DUPLICATE_BLOCK_ID",
            file: "memories.md",
            blockId,
          }),
        ),
      ),
    );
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
      const entry = `Action (${reference}) ^e2`;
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
