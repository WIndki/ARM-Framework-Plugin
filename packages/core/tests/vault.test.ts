import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseFrontmatter, stringifyFrontmatter } from "@/fs/yaml-utils";
import type { TempWorkspace } from "@/testing";
import { createTempWorkspace } from "@/testing";
import { normalizeSemanticText } from "@/vault/memory-document";
import { ProvenanceVerifier } from "@/verifier/provenance-verifier";

const workspaces: TempWorkspace[] = [];

async function workspace(): Promise<TempWorkspace> {
  const current = await createTempWorkspace();
  workspaces.push(current);
  return current;
}

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((current) => current.cleanup()));
});

it.each([
  "[stale: needs review]",
  "[downgraded: needs review]",
  "-> see [[memories_001.md#^s2]]",
  "→ 见 [[#^s2]]",
  "[contradicted: [[memories_001.md#^s2]]]",
])("normalizes the status annotation %s", (annotation) => {
  expect(
    normalizeSemanticText(
      ["Fact", annotation, "[[memories_001.md#^e1]] ^s1"].join(" "),
    ),
  ).toBe("Fact [[#^e1]]");
});

it("round-trips YAML frontmatter and rejects executable and non-YAML engines", () => {
  const data = { version: 1, trajectory: ["session.jsonl"] };
  const body = "## Episodic\n\n## Semantic\n";
  expect(parseFrontmatter(stringifyFrontmatter(body, data))).toMatchObject({
    data,
    content: body,
  });
  for (const engine of ["js", "JavaScript", "coffee", "coffeescript", "cson"]) {
    expect(() => parseFrontmatter(`---${engine}\n{}\n---\n`)).toThrow(
      "Executable frontmatter is forbidden",
    );
  }
  expect(() => parseFrontmatter("---json\n{}\n---\n")).toThrow(
    "Expected YAML frontmatter",
  );
});

describe("ObsidianVault", () => {
  it("protects cached documents and their nested references from mutation", async () => {
    const { vault } = await workspace();
    await vault.initialize();
    const content = [
      "---",
      "version: 0",
      "status: active",
      "trajectory: [transcript.jsonl]",
      "---",
      "",
      "## Episodic",
      "",
      "Observed (transcript.jsonl:L1) ^e1",
      "",
      "## Semantic",
      "",
      "Missing source [[#^e99]] ^s1",
      "",
    ].join("\n");
    await writeFile(vault.activeFilename, content);
    const filename = "memories_001.md";
    const archive = content.replace("status: active", "status: archived");
    await writeFile(path.join(vault.memoryDirectory, filename), archive);
    const archivedContent = await vault.readArchiveContent(filename);
    for (const document of [
      vault.parse(content),
      vault.parse(archivedContent, filename),
    ]) {
      const block = document.semantics[0];
      const link = block?.wikilinks[0];
      const ref = document.episodics[0]?.trajectoryRefs[0];
      if (!block || !link || !ref) throw new Error("Missing memory references");
      const replace = (target: object, key: string, value: unknown) =>
        Object.assign(target, { [key]: value });
      expect(() => replace(document, "markdown", "")).toThrow(TypeError);
      expect(() => replace(document.headings, "0", "Other")).toThrow(TypeError);
      expect(() =>
        replace(document.frontmatter.trajectory as object, "0", "other.jsonl"),
      ).toThrow(TypeError);
      expect(() => replace(block, "id", "s2")).toThrow(TypeError);
      expect(() => replace(link, "target", "#^e1")).toThrow(TypeError);
      expect(() => replace(ref, "startUnit", 2)).toThrow(TypeError);
    }
    expect(vault.parse(content).semantics[0]?.wikilinks[0]?.target).toBe(
      "#^e99",
    );
    await unlink(path.join(vault.memoryDirectory, filename));
    const snapshot = await vault.readSnapshot();
    await expect(
      new ProvenanceVerifier(vault).verify(snapshot, snapshot, [], {
        mode: "snapshot",
      }),
    ).resolves.toMatchObject({
      valid: false,
      errors: expect.arrayContaining([
        expect.objectContaining({ code: "BROKEN_ANCHOR_REF", blockId: "s1" }),
      ]),
    });
  });

  it("detects an archive change after reading a committed snapshot", async () => {
    const current = await workspace();
    await current.vault.initialize();
    const filename = "memories_001.md";
    const archive = path.join(current.vault.memoryDirectory, filename);
    const content = (await current.vault.readActiveContent()).replace(
      "status: active",
      "status: archived",
    );
    await writeFile(archive, content);
    const snapshot = await current.vault.readSnapshot();
    const parsed = current.vault.parse(content, filename);
    const next = await current.vault.readSnapshot();
    expect(next).toEqual(snapshot);
    expect(current.vault.parse(content, filename)).toBe(parsed);
    const updated = content.replace("version: 0", "version: 1");
    await writeFile(archive, updated);
    expect((await current.vault.readSnapshot()).archives[filename]).toBe(
      updated,
    );
    await unlink(archive);
    expect((await current.vault.readSnapshot()).archives).toEqual({});
    await writeFile(archive, content);
    expect((await current.vault.readSnapshot()).archives[filename]).toBe(
      content,
    );
    expect(current.vault.parse(content, filename)).not.toBe(parsed);
  });

  it("initializes with empty trajectory list by default and accepts it in verifier", async () => {
    const current = await workspace();
    const filename = await current.vault.initialize();
    const initial = await readFile(filename, "utf8");
    expect(initial).toContain("trajectory: []");
    const snapshot = await current.vault.readSnapshot();
    const verification = await new ProvenanceVerifier(current.vault).verify(
      snapshot,
      snapshot,
      [],
    );
    expect(verification.valid).toBe(true);
  });

  it("initializes the v0 template idempotently and parses sections, statuses and references", async () => {
    const current = await workspace();
    const filename = await current.vault.initialize("transcript.jsonl");
    const initial = await readFile(filename, "utf8");
    expect(initial).toContain("version: 0");
    expect(initial).toContain("## Episodic");
    expect(await current.vault.initialize("other.jsonl")).toBe(filename);
    expect(await readFile(filename, "utf8")).toBe(initial);

    const content = [
      "---",
      "version: 4",
      "status: active",
      "trajectory: transcript.jsonl",
      "---",
      "",
      "## Archive Index",
      "",
      "[[memories_001]]",
      "",
      "## Episodic",
      "",
      "Read screenshot ![[assets/crop.png]] and detail [[memories_001#^e9]] (transcript.jsonl:L41-L45) ^e10",
      "",
      "Hermes row (state.db#session:sess_01:msg:14) ^e11",
      "",
      "## Semantic",
      "",
      "The account uses region east (来源：[[#^e10]]) ^s12",
      "",
      "~~The old time~~ → 见 [[#^s13]]（来源：[[#^e10]]） ^s12",
      "",
      "A stale note [stale]（来源：[[#^e10]]） ^s13",
      "",
      "A disagreement [contradicted: [[#^s12]]]（来源：[[#^e10]]） ^s14",
      "",
      "A reduced note [downgraded]（来源：[[#^e10]]） ^s15",
      "",
    ].join("\n");
    const document = current.vault.parse(content);
    expect(document.headings).toEqual([
      "Archive Index",
      "Episodic",
      "Semantic",
    ]);
    expect(document.archiveIndex).toEqual(["[[memories_001]]"]);
    expect(document.episodics.map((block) => block.id)).toEqual(["e10", "e11"]);
    expect(document.episodics[0]).toMatchObject({
      trajectoryRefs: [
        { source: "transcript.jsonl", startUnit: 41, endUnit: 45 },
      ],
      wikilinks: [
        { target: "assets/crop.png", embed: true },
        { target: "memories_001#^e9", embed: false },
      ],
    });
    expect(document.episodics[1]?.trajectoryRefs).toEqual([
      { source: "state.db#session:sess_01", startUnit: 14 },
    ]);
    expect(document.semantics.map((block) => block.status)).toEqual([
      "active",
      "superseded",
      "stale",
      "contradicted",
      "downgraded",
    ]);
  });

  it("computes global IDs, finds archive numbers and expands beyond three digits", async () => {
    const current = await workspace();
    await current.vault.initialize();
    const archive = [
      "---",
      "version: 3",
      "status: archived",
      "trajectory: transcript.jsonl",
      "---",
      "",
      "## Episodic",
      "",
      "Old record (transcript.jsonl:L1) ^e42",
      "",
      "## Semantic",
      "",
      "Old preference (来源：[[#^e42]]) ^s37",
      "",
    ].join("\n");
    await writeFile(
      path.join(current.vault.memoryDirectory, "memories_999.md"),
      archive,
      "utf8",
    );
    expect(await current.vault.scanArchives()).toMatchObject({
      maxEpisodicId: 42,
      maxSemanticId: 37,
      nextArchiveFilename: "memories_1000.md",
    });
  });

  it("resolves normalized links, unique bare filenames and rejects ambiguous and missing assets", async () => {
    const current = await workspace();
    await current.vault.initialize();
    const image = path.join(current.workspaceRoot, "assets", "crop.png");
    await mkdir(path.dirname(image), { recursive: true });
    await writeFile(image, "image-bytes");
    expect(
      await current.vault.resolveAsset("assets/crop.png|crop#^image"),
    ).toBe(image);
    expect(await current.vault.resolveAsset("crop.png")).toBe(image);
    const archive = path.join(current.vault.memoryDirectory, "memories_001.md");
    await writeFile(archive, "archive");
    expect(await current.vault.resolveAsset(".arm/memories_001.md")).toBe(
      archive,
    );
    await expect(
      current.vault.resolveAsset("missing.png"),
    ).rejects.toMatchObject({ code: "MISSING_ASSET_FILE" });

    for (const directory of ["first", "second"]) {
      const candidate = path.join(
        current.workspaceRoot,
        directory,
        "duplicate.png",
      );
      await mkdir(path.dirname(candidate), { recursive: true });
      await writeFile(candidate, directory);
    }
    await expect(
      current.vault.resolveAsset("duplicate.png"),
    ).rejects.toMatchObject({
      code: "AMBIGUOUS_ASSET_FILE",
      statusCode: 409,
      message: expect.stringContaining("Ambiguous asset file"),
    });
    const ambiguity = await current.vault
      .resolveAsset("duplicate.png")
      .catch(String);
    expect(ambiguity).not.toContain(current.workspaceRoot);
    expect(ambiguity).toContain("first/duplicate.png");
    await expect(current.vault.resolveAsset("../outside.png")).rejects.toThrow(
      RangeError,
    );
    await expect(
      current.vault.resolveAsset("../memories_001.md"),
    ).rejects.toThrow(RangeError);
  });
});
