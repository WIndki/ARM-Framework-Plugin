import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { z } from "zod";
import { parseFrontmatter } from "@/fs/yaml-utils";
import { type SemanticStatus, SemanticStatusSchema } from "@/types/domain";

import {
  type MemoryBlock,
  type ParsedMemoryDocument,
  ParsedMemoryDocumentSchema,
  type ParsedTrajectoryRef,
  type ParsedWikilink,
} from "./memory-document-schema";

export type {
  MemoryBlock,
  ParsedMemoryDocument,
  ParsedTrajectoryRef,
  ParsedWikilink,
} from "./memory-document-schema";

const versionSchema = z.int().nonnegative();
const markdownProcessor = unified().use(remarkParse).use(remarkGfm).freeze();
export const archiveFilenamePattern = /^memories_(\d+)\.md$/u;

export function archiveNumber(filename: string): number {
  return Number(filename.match(archiveFilenamePattern)?.[1] ?? 0);
}

export function compareArchiveFilenames(left: string, right: string): number {
  return archiveNumber(left) - archiveNumber(right);
}

export function memoryVersion(content: string): number {
  return versionSchema.parse(parseFrontmatter(content).data.version);
}
const statusPattern = /\[(stale|contradicted|downgraded)(?::[^\]]*)?\]/u;
const trajectoryCitation =
  /([^()（）]+?):L(\d+)(?:-L?(\d+))?|([^()（）]+?#session:[^()（）:]+):msg:(\d+)/u;
const trajectoryPattern = new RegExp(
  `[（(](?:${trajectoryCitation.source})[）)]`,
  "gu",
);
const sourceCitation = new RegExp(trajectoryCitation.source, "gu");
const wikilinkPattern = /(!?)\[\[([^\]]+)\]\]/gu;
const memoryAnchorWikilink =
  /\[\[\s*(memories(?:_\d+)?(?:\.md)?)?#\^([es]\d+)\s*(\|[^\]]*)?\]\]/gu;
const anchorPattern = /\^([es][1-9]\d*)\s*$/u;
const anchorMarkerPattern = /\^[es]\d+/gu;

function plainText(node: unknown): string {
  if (node === null || typeof node !== "object") return "";
  const value = node as { value?: unknown; children?: unknown[] };
  if (typeof value.value === "string") return value.value;
  return value.children?.map(plainText).join("") ?? "";
}

function parseCitationUnit(digits: string): number {
  const unit = Number(digits);
  return Number.isSafeInteger(unit) ? unit : 0;
}

function parseTrajectoryRefs(text: string): ParsedTrajectoryRef[] {
  const refs: ParsedTrajectoryRef[] = [];
  for (const match of text.matchAll(trajectoryPattern)) {
    const source = match[1] ?? match[4];
    const start = match[2] ?? match[5];
    if (source !== undefined && start !== undefined) {
      const startUnit = parseCitationUnit(start);
      const endUnit =
        match[3] === undefined ? startUnit : parseCitationUnit(match[3]);
      refs.push({
        source,
        startUnit,
        ...(endUnit === startUnit ? {} : { endUnit }),
      });
    }
  }
  return refs;
}

function parseWikilinks(text: string): ParsedWikilink[] {
  return Array.from(text.matchAll(wikilinkPattern), (match) => ({
    embed: match[1] === "!",
    target: (match[2] ?? "").trim(),
  }));
}

function referenceText(node: unknown): string {
  if (node === null || typeof node !== "object") return "";
  const value = node as {
    type?: string;
    value?: unknown;
    children?: unknown[];
  };
  if (value.type === "inlineCode" || value.type === "code") return "";
  if (typeof value.value === "string") return value.value;
  return value.children?.map(referenceText).join("") ?? "";
}

function hasDelete(node: unknown): boolean {
  if (node === null || typeof node !== "object") return false;
  const value = node as { type?: string; children?: unknown[] };
  return value.type === "delete" || (value.children?.some(hasDelete) ?? false);
}

function detectStatus(text: string, node: unknown): SemanticStatus {
  const marker = text.match(statusPattern)?.[1];
  if (marker !== undefined) return SemanticStatusSchema.parse(marker);
  if (hasDelete(node)) return "superseded";
  return "active";
}

function sourceText(node: unknown, content: string): string {
  if (node === null || typeof node !== "object") return "";
  const positioned = node as {
    position?: { start: { offset?: number }; end: { offset?: number } };
  };
  const start = positioned.position?.start.offset;
  const end = positioned.position?.end.offset;
  return start !== undefined && end !== undefined
    ? content.slice(start, end)
    : plainText(node);
}

function sectionBlocks(
  nodes: readonly unknown[],
  section: string,
  content: string,
) {
  const blocks: MemoryBlock[] = [];
  const details: string[] = [];
  const expectedPrefix = section === "Episodic" ? "e" : "s";
  let malformed = false;
  for (const node of nodes) {
    if (node === null || typeof node !== "object") continue;
    const block = node as { type?: string; children?: unknown[] };
    if (block.type !== "paragraph") {
      if (block.type === "thematicBreak" || plainText(node).trim().length > 0) {
        malformed = true;
        details.push(
          `${section} contains a Markdown ${block.type ?? "non-paragraph"} node; use plain paragraphs separated by blank lines without lists, headings, or dividers`,
        );
      }
      continue;
    }
    const text = sourceText(node, content).trim();
    if (!text) continue;
    const visibleText = referenceText(node).trim();
    const markerText = visibleText.replace(/!?\[\[[^\]]+\]\]/gu, "");
    const markers = markerText.match(anchorMarkerPattern) ?? [];
    const anchor = visibleText.match(anchorPattern);
    if (anchor === null || markers.length !== 1) {
      malformed = true;
      if (anchor === null) {
        details.push(
          `${section} paragraph must end with bare ^${expectedPrefix}N (no backticks or trailing punctuation after the anchor)`,
        );
      }
      if (markers.length !== 1) {
        details.push(
          `${section} paragraph contains ${markers.length} block anchors; separate each entry with a blank line`,
        );
      }
      continue;
    }
    const prefix = anchor[1]?.[0];
    if (
      (section === "Episodic" && prefix !== "e") ||
      (section === "Semantic" && prefix !== "s")
    ) {
      malformed = true;
      details.push(
        `${section} paragraph uses ^${anchor[1]} instead of ^${expectedPrefix}N`,
      );
      continue;
    }
    const shared = {
      id: anchor[1] as string,
      text,
      trajectoryRefs: parseTrajectoryRefs(visibleText),
      wikilinks: parseWikilinks(visibleText),
    };
    blocks.push(
      section === "Semantic"
        ? { ...shared, status: detectStatus(visibleText, node) }
        : shared,
    );
  }
  return { blocks, malformed, details };
}

export function parseMemoryDocument(content: string): ParsedMemoryDocument {
  const parsed = parseFrontmatter(content);
  const frontmatter =
    ParsedMemoryDocumentSchema.unwrap().shape.frontmatter.parse(parsed.data);
  const tree = markdownProcessor.parse(parsed.content) as {
    children: Array<{ type?: string; depth?: number; children?: unknown[] }>;
  };
  const headings: string[] = [];
  let activeSection = "";
  let archiveIndex: string[] = [];
  let episodics: MemoryBlock[] = [];
  let semantics: MemoryBlock[] = [];
  const malformedSections: string[] = [];
  const malformedDetails: string[] = [];
  let sectionNodes: unknown[] = [];
  const flush = () => {
    if (activeSection === "Archive Index")
      archiveIndex = sectionNodes
        .map((node) => sourceText(node, parsed.content).trim())
        .filter(Boolean);
    if (activeSection === "Episodic") {
      const result = sectionBlocks(sectionNodes, "Episodic", parsed.content);
      episodics = result.blocks;
      if (result.malformed) {
        malformedSections.push("Episodic");
        malformedDetails.push(...result.details);
      }
    }
    if (activeSection === "Semantic") {
      const result = sectionBlocks(sectionNodes, "Semantic", parsed.content);
      semantics = result.blocks;
      if (result.malformed) {
        malformedSections.push("Semantic");
        malformedDetails.push(...result.details);
      }
    }
  };
  for (const node of tree.children) {
    if (node.type === "heading" && node.depth === 2) {
      flush();
      activeSection = plainText(node).trim();
      headings.push(activeSection);
      sectionNodes = [];
    } else if (activeSection) {
      sectionNodes.push(node);
    }
  }
  flush();
  return {
    frontmatter,
    headings,
    archiveIndex,
    episodics,
    semantics,
    malformedSections,
    malformedDetails: Array.from(new Set(malformedDetails)),
    markdown: parsed.content,
  };
}

function rewriteMarkdownText(
  markdown: string,
  replacer: (segment: string) => string,
): string {
  type MarkdownNode = {
    type: string;
    position?: ReturnType<typeof markdownProcessor.parse>["position"];
    children?: readonly MarkdownNode[];
  };
  let cursor = 0;
  const segments: string[] = [];
  // 按 Markdown 节点的源码位置保留代码原文，包括定界符和空白。
  const visit = (node: MarkdownNode) => {
    if (node.type === "code" || node.type === "inlineCode") {
      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      if (start === undefined || end === undefined)
        throw new Error("Markdown code node is missing source offsets");
      segments.push(
        replacer(markdown.slice(cursor, start)),
        markdown.slice(start, end),
      );
      cursor = end;
    } else node.children?.forEach(visit);
  };
  visit(markdownProcessor.parse(markdown));
  segments.push(replacer(markdown.slice(cursor)));
  return segments.join("");
}

export function localizeActiveMemoryLinks(
  text: string,
  targetForId?: (id: string) => string,
): string {
  return rewriteMarkdownText(text, (segment) =>
    segment.replace(
      memoryAnchorWikilink,
      (link, stem: string | undefined, id: string, alias?: string) => {
        if (
          stem === "memories" ||
          stem === "memories.md" ||
          (stem === undefined && targetForId)
        )
          return `[[${targetForId?.(id) ?? ""}#^${id}${alias ?? ""}]]`;
        return link;
      },
    ),
  );
}

export function normalizeSemanticText(text: string): string {
  const normalized = rewriteMarkdownText(text, (segment) =>
    segment.replace(memoryAnchorWikilink, "[[#^$2$3]]").replace(/~~/gu, ""),
  );
  return normalized
    .replace(/\^s\d+\s*$/u, "")
    .replace(
      /\s*(?:->|→)\s*(?:(?:见|see)\s*)?\[\[(?:memories_\d+(?:\.md)?)?#\^s\d+\]\]/gu,
      "",
    )
    .replace(/\s*\[(?:stale|downgraded)(?::[^\]]*)?\]/gu, "")
    .replace(
      /\s*\[contradicted:\s*(?:(?:见|see)\s*)?\[\[(?:memories_\d+(?:\.md)?)?#\^s[1-9]\d*\]\]\]/gu,
      "",
    )
    .replace(/[（(]来源[:：]([^）)]*)[）)]/gu, (whole, source: string) => {
      const remaining = source
        .replace(/!?\[\[[^\]]+\]\]/gu, "")
        .replace(sourceCitation, "")
        .replace(/[、,，\s]/gu, "");
      return remaining.length === 0 ? "" : whole;
    })
    .trim();
}
