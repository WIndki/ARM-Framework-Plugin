import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TempWorkspace } from "@/testing";
import { createTempWorkspace } from "@/testing";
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

describe("ObsidianVault", () => {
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
    await expect(current.vault.resolveAsset("duplicate.png")).rejects.toThrow(
      "Ambiguous asset file",
    );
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
