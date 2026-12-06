import path from "node:path";
import {
  applyPatch,
  parsePatch,
  type StructuredPatch,
  type StructuredPatchHunk,
} from "diff";
import { z } from "zod";
import { stringifyFrontmatter } from "@/fs/yaml-utils";
import {
  archiveFilenamePattern,
  localizeActiveMemoryLinks,
} from "./memory-document";
import type { MemorySnapshot, ObsidianVault } from "./obsidian-vault";

const hunkSchema = z.strictObject({
  oldStart: z.int().nonnegative(),
  oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  lines: z
    .array(z.string().regex(/^[ +-]/u))
    .describe(
      "Diff lines starting with ' ' (unchanged context), '-' (removed), or '+' (added).",
    ),
});

const targetFileSchema = z.string().min(1).optional();
const patchInputSchema = z
  .strictObject({
    targetFile: targetFileSchema,
    mode: z.literal("patch"),
    unifiedDiff: z
      .string()
      .min(1)
      .optional()
      .describe(
        "Standard unified diff with @@ hunk headers and localized changes.",
      ),
    hunks: z
      .array(hunkSchema)
      .min(1)
      .optional()
      .describe("Localized unified diff hunks to apply to memories.md."),
  })
  .refine(
    ({ unifiedDiff, hunks }) =>
      (unifiedDiff === undefined) !== (hunks === undefined),
    "Provide exactly one of unifiedDiff or hunks",
  );

const rolloverInputSchema = z.strictObject({
  targetFile: targetFileSchema,
  mode: z.literal("rollover"),
  rollover: z.strictObject({
    archiveIndex: z.string().trim().min(1),
    episodicEntries: z.array(z.string().trim().min(1)).readonly().optional(),
  }),
});

export const StagedMemoryOperationSchema = z.discriminatedUnion("mode", [
  patchInputSchema,
  rolloverInputSchema,
]);
export type StagedMemoryOperation = z.infer<typeof StagedMemoryOperationSchema>;

// 补正模型输出 hunk 中空上下文行与行数统计偏差，同时保留 diff 上下文匹配校验。
function normalizeHunk(hunk: StructuredPatchHunk): StructuredPatchHunk {
  const lines = hunk.lines.map((line) => (line === "" ? " " : line));
  let oldLines = 0;
  let newLines = 0;
  for (const line of lines) {
    if (!line.startsWith("+") && !line.startsWith("\\")) oldLines += 1;
    if (!line.startsWith("-") && !line.startsWith("\\")) newLines += 1;
  }
  return {
    ...hunk,
    oldLines,
    newLines,
    lines,
  };
}

function normalizeStructuredPatch(patch: StructuredPatch): StructuredPatch {
  return {
    oldFileName: patch.oldFileName,
    newFileName: patch.newFileName,
    oldHeader: patch.oldHeader ?? "",
    newHeader: patch.newHeader ?? "",
    hunks: patch.hunks.map(normalizeHunk),
  };
}

export class StagedMemoryTransaction {
  private staged: MemorySnapshot;

  constructor(
    readonly vault: ObsidianVault,
    readonly committed: MemorySnapshot,
  ) {
    this.staged = {
      activeContent: committed.activeContent,
      archives: { ...committed.archives },
    };
  }

  get snapshot(): MemorySnapshot {
    return {
      activeContent: this.staged.activeContent,
      archives: { ...this.staged.archives },
      ...(this.staged.createdArchive === undefined
        ? {}
        : { createdArchive: this.staged.createdArchive }),
    };
  }

  get activeContent(): string {
    return this.staged.activeContent;
  }

  get createdArchive(): MemorySnapshot["createdArchive"] {
    return this.staged.createdArchive;
  }

  applyPatch(raw: StagedMemoryOperation): MemorySnapshot {
    const input = StagedMemoryOperationSchema.parse(raw);
    const rawTarget = input.targetFile ?? "memories.md";
    const normalized = rawTarget.replaceAll("\\", "/");
    const activeRel = path
      .relative(this.vault.workspaceRoot, this.vault.activeFilename)
      .replaceAll("\\", "/");
    const memoryDirRel = path
      .relative(this.vault.workspaceRoot, this.vault.memoryDirectory)
      .replaceAll("\\", "/");
    const target = normalized === activeRel ? "memories.md" : normalized;
    if (target !== "memories.md") {
      const archiveCandidate = target.startsWith(`${memoryDirRel}/`)
        ? target.slice(memoryDirRel.length + 1)
        : target;
      const isArchive = archiveFilenamePattern.test(archiveCandidate);
      if (
        isArchive &&
        (archiveCandidate in this.staged.archives ||
          archiveCandidate === this.staged.createdArchive?.filename)
      ) {
        throw Object.assign(
          new Error(`Frozen archive cannot be modified: ${archiveCandidate}`),
          { code: "ARCHIVE_IMMUTABLE" },
        );
      }
      throw new Error(
        `Only memories.md (or ${activeRel}) can be edited in a staged transaction`,
      );
    }
    if (input.mode === "rollover") {
      return this.rolloverArchive(input);
    }
    this.applyLocalPatch(input);
    return this.snapshot;
  }

  private applyLocalPatch(input: z.infer<typeof patchInputSchema>): void {
    let patch: StructuredPatch;
    if (input.hunks !== undefined) {
      patch = normalizeStructuredPatch({
        oldFileName: "memories.md",
        newFileName: "memories.md",
        oldHeader: "",
        newHeader: "",
        hunks: input.hunks,
      });
    } else {
      const parsed = parsePatch(input.unifiedDiff ?? "");
      if (parsed.length !== 1 || !parsed[0]?.hunks.length) {
        throw new Error(
          "unifiedDiff must describe exactly one patch with at least one hunk",
        );
      }
      patch = normalizeStructuredPatch(parsed[0]);
    }
    const updated = applyPatch(this.staged.activeContent, patch, {
      fuzzFactor: 2,
    });
    if (updated === false || updated === this.staged.activeContent)
      throw new Error("Patch did not apply a memory change");
    this.staged = {
      activeContent: updated,
      archives: { ...this.staged.archives },
      ...(this.staged.createdArchive === undefined
        ? {}
        : { createdArchive: this.staged.createdArchive }),
    };
  }

  private rolloverArchive(
    input: z.infer<typeof rolloverInputSchema>,
  ): MemorySnapshot {
    if (this.staged.createdArchive)
      throw new Error("A transaction can create only one archive");
    if (this.staged.activeContent !== this.committed.activeContent)
      throw new Error(
        "Cannot roll over after staging patch hunks on memories.md in the same batch",
      );
    const current = this.vault.parse(
      this.committed.activeContent,
      "memories.md",
    );
    const stats = this.vault.scanArchivesForSnapshot(this.committed);
    const filename = stats.nextArchiveFilename;
    if (filename in this.staged.archives)
      throw new Error(`Archive already exists: ${filename}`);
    const archivedFrontmatter = { ...current.frontmatter, status: "archived" };
    const archiveContent = stringifyFrontmatter(
      localizeActiveMemoryLinks(current.markdown),
      archivedFrontmatter,
    );
    const nextFrontmatter = {
      ...current.frontmatter,
      version: Number(current.frontmatter.version),
      status: "active",
      prev: `[[${filename.replace(/\.md$/u, "")}]]`,
    };
    const activeSemantics = current.semantics.filter(
      (entry) => entry.status === "active",
    );
    const activeIds = new Set(activeSemantics.map(({ id }) => id));
    const archiveStem = filename.replace(/\.md$/u, "");
    const activeEntries = activeSemantics.map((entry) =>
      localizeActiveMemoryLinks(entry.text, (id) =>
        activeIds.has(id) ? "" : archiveStem,
      ),
    );
    const body = [
      "## Archive Index",
      "",
      input.rollover.archiveIndex,
      "",
      "## Episodic",
      "",
      ...(input.rollover.episodicEntries ?? []).flatMap((entry) => [entry, ""]),
      "## Semantic",
      "",
      ...activeEntries.flatMap((entry) => [entry, ""]),
    ]
      .join("\n")
      .replace(/\n+$/u, "\n");
    this.staged = {
      activeContent: stringifyFrontmatter(body, nextFrontmatter),
      archives: { ...this.staged.archives },
      createdArchive: { filename, content: archiveContent },
    };
    return this.snapshot;
  }
}
