import { parseMemoryDocument } from "@windki/arm-core";
import { expect, it } from "vitest";
import {
  anchorLabel,
  anchorTarget,
  isImageAssetTarget,
  linksTo,
} from "@/memory-links";

it("parses local and file-qualified Obsidian anchors", () => {
  expect(anchorTarget("#^e1")).toEqual({ id: "e1" });
  expect(anchorTarget(" memories#^s2 ")).toEqual({
    id: "s2",
    file: "memories.md",
  });
  expect(anchorTarget("memories_002.md#^e3|Observation")).toEqual({
    id: "e3",
    file: "memories_002.md",
  });
  expect(anchorTarget("#^e0")).toBeUndefined();
  expect(anchorTarget("other.md#^e1")).toBeUndefined();
});

it("matches links against both the document and block ID", () => {
  const [block] = parseMemoryDocument(
    "## Episodic\n\n## Semantic\n\nFinding [[#^e1]] [[memories_002#^e2|Other observation]] ^s1\n",
  ).semantics;
  if (!block) throw new Error("Expected semantic block s1");
  const from = { file: "memories_001.md", block };
  expect(linksTo(from, { file: from.file, id: "e1" })).toBe(true);
  expect(linksTo(from, { file: "memories_002.md", id: "e2" })).toBe(true);
  expect(linksTo(from, { file: "memories_002.md", id: "e1" })).toBe(false);
  expect(linksTo(from, { file: from.file, id: "e2" })).toBe(false);
});

it("labels local and file-qualified anchors", () => {
  expect(anchorLabel({ id: "s1" })).toBe("^s1");
  expect(anchorLabel({ file: "memories_002.md", id: "e2" })).toBe(
    "memories_002.md #^e2",
  );
});

it("recognizes image extensions with wiki suffixes", () => {
  expect(isImageAssetTarget("assets/crop.PNG|Crop")).toBe(true);
  expect(isImageAssetTarget("assets/crop.jpeg#heading")).toBe(true);
  expect(isImageAssetTarget("assets/crop.webp")).toBe(true);
  expect(isImageAssetTarget("assets/crop.png.txt")).toBe(false);
  expect(isImageAssetTarget("assets/document.pdf|crop.png")).toBe(false);
  expect(isImageAssetTarget("memories_002#^e2")).toBe(false);
});
