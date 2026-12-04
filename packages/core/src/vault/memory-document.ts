import matter from "gray-matter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { z } from "zod";
import { type SemanticStatus, SemanticStatusSchema } from "@/types/domain";

export interface MemoryBlock {
  readonly id: string;
  readonly text: string;
  readonly status?: SemanticStatus;
  readonly trajectoryRefs: readonly ParsedTrajectoryRef[];
  readonly wikilinks: readonly ParsedWikilink[];
}

export interface ParsedTrajectoryRef {
  readonly source: string;
  readonly startUnit: number;
  readonly endUnit?: number;
}

export interface ParsedWikilink {
  readonly target: string;
  readonly embed: boolean;
}

export interface ParsedMemoryDocument {
  readonly frontmatter: Record<string, unknown>;
  readonly headings: readonly string[];
  readonly archiveIndex: readonly string[];
  readonly episodics: readonly MemoryBlock[];
  readonly semantics: readonly MemoryBlock[];
  readonly malformedSections: readonly string[];
  readonly malformedDetails: readonly string[];
  readonly markdown: string;
}

const frontmatterSchema = z.record(z.string(), z.unknown());
const statusPattern = /\[(stale|contradicted|downgraded)(?::[^\]]*)?\]/u;
const trajectoryPattern =
  /[（(]([^()（）]+?):L(\d+)(?:-L?(\d+))?[）)]|[（(]([^()（）]+?#session:[^()（）:]+):msg:(\d+)[）)]/gu;
const wikilinkPattern = /(!?)\[\[([^\]]+)\]\]/gu;
const anchorPattern = /\^([es][1-9]\d*)\s*$/u;
const anchorMarkerPattern = /\^[es]\d+/gu;

function plainText(node: unknown): string {
  if (node === null || typeof node !== "object") return "";
  const value = node as { value?: unknown; children?: unknown[] };
  if (typeof value.value === "string") return value.value;
  return value.children?.map(plainText).join("") ?? "";
}

function parseTrajectoryRefs(text: string): ParsedTrajectoryRef[] {
  const refs: ParsedTrajectoryRef[] = [];
  for (const match of text.matchAll(trajectoryPattern)) {
    const source = match[1] ?? match[4];
    const startUnit = Number(match[2] ?? match[5]);
    const endUnit = match[3] === undefined ? startUnit : Number(match[3]);
    if (source !== undefined) {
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

function detectStatus(text: string): SemanticStatus {
  const marker = text.match(statusPattern)?.[1];
  if (marker !== undefined) return SemanticStatusSchema.parse(marker);
  if (/~~/u.test(text)) return "superseded";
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
      trajectoryRefs: parseTrajectoryRefs(referenceText(node)),
      wikilinks: parseWikilinks(referenceText(node)),
    };
    blocks.push(
      section === "Semantic"
        ? { ...shared, status: detectStatus(text) }
        : shared,
    );
  }
  return { blocks, malformed, details };
}

export function parseMemoryDocument(content: string): ParsedMemoryDocument {
  const parsed = matter(content);
  const frontmatter = frontmatterSchema.parse(parsed.data);
  const tree = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .parse(parsed.content) as {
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

export function normalizeSemanticText(text: string): string {
  const normalized = text
    .replace(/\[\[(?:memories_\d+)?#(\^e\d+)\]\]/gu, "[[$1]]")
    .replace(/\^s\d+\s*$/u, "")
    .replace(/~~/gu, "")
    .replace(/\s*→\s*见\s*\[\[#\^s\d+\]\]/gu, "")
    .replace(/\s*\[(?:stale|downgraded)\]/gu, "")
    .replace(/\s*\[contradicted:\s*见\s*\[\[#\^s[1-9]\d*\]\]\]/gu, "");
  return normalized
    .replace(/[（(]来源：([^）)]*)[）)]/gu, (whole, source: string) => {
      const remaining = source
        .replace(/!?\[\[[^\]]+\]\]/gu, "")
        .replace(/(?:[^()（）\s]+):L\d+(?:-L?\d+)?/gu, "")
        .replace(/[、,，\s]/gu, "");
      return remaining.length === 0 ? "" : whole;
    })
    .trim();
}
