import path from "node:path";
import {
  applyPatch,
  parsePatch,
  type StructuredPatch,
  type StructuredPatchHunk,
} from "diff";
import matter from "gray-matter";
import { z } from "zod";
import { parseMemoryDocument } from "./memory-document";
import type { MemorySnapshot, ObsidianVault } from "./obsidian-vault";

const hunkSchema = z.strictObject({
  oldStart: z.int().nonnegative(),
  oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  lines: z
    .array(z.string())
    .describe(
      "Diff lines starting with ' ' (unchanged context), '-' (removed), or '+' (added).",
    ),
});

const patchInputSchema = z.strictObject({
  targetFile: z
    .string()
    .min(1)
    .describe("Active memory file to edit; pass 'memories.md'."),
  mode: z.literal("patch"),
  unifiedDiff: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Standard unified diff string (with @@ hunk headers) modifying localized lines of memories.md.",
    ),
  patch: z
    .strictObject({
      oldFileName: z.string(),
      newFileName: z.string(),
      oldHeader: z.string().optional(),
      newHeader: z.string().optional(),
      hunks: z.array(hunkSchema).min(1),
    })
    .optional()
    .describe(
      "Structured unified diff patch; keep oldHeader/newHeader empty and place diff lines in hunks[].",
    ),
  hunks: z
    .array(hunkSchema)
    .min(1)
    .optional()
    .describe("Localized unified diff hunks to apply to memories.md."),
});

const rolloverInputSchema = z.strictObject({
  targetFile: z
    .string()
    .min(1)
    .describe("Active memory file to roll over; pass 'memories.md'."),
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

  async applyPatch(input: StagedMemoryOperation): Promise<MemorySnapshot> {
    const rawTarget = z.string().min(1).parse(input.targetFile);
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
      const isArchive = /^memories_\d+\.md$/u.test(archiveCandidate);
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
    const normalizedInput = { ...input, targetFile: "memories.md" };
    if (normalizedInput.mode === "rollover") {
      return this.rolloverArchive(rolloverInputSchema.parse(normalizedInput));
    }
    this.applyLocalPatch(patchInputSchema.parse(normalizedInput));
    return this.snapshot;
  }

  private applyLocalPatch(input: z.infer<typeof patchInputSchema>): void {
    if (
      input.patch === undefined &&
      input.hunks === undefined &&
      input.unifiedDiff === undefined
    ) {
      throw new TypeError(
        "A unified diff or at least one diff hunk is required",
      );
    }
    let patch: StructuredPatch;
    if (input.patch !== undefined) {
      patch = normalizeStructuredPatch({
        ...input.patch,
        oldHeader: input.patch.oldHeader ?? "",
        newHeader: input.patch.newHeader ?? "",
      });
    } else if (input.hunks !== undefined) {
      patch = normalizeStructuredPatch({
        oldFileName: input.targetFile,
        newFileName: input.targetFile,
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

  private async rolloverArchive(
    input: z.infer<typeof rolloverInputSchema>,
  ): Promise<MemorySnapshot> {
    if (this.staged.createdArchive)
      throw new Error("A transaction can create only one archive");
    if (this.staged.activeContent !== this.committed.activeContent)
      throw new Error(
        "Revert staged hunks before rolling over committed memory",
      );
    const current = parseMemoryDocument(this.committed.activeContent);
    const stats = this.vault.scanArchivesForSnapshot(this.committed);
    const filename = stats.nextArchiveFilename;
    if (filename in this.staged.archives)
      throw new Error("Archive already exists: " + filename);
    const archivedFrontmatter = { ...current.frontmatter, status: "archived" };
    const archiveContent = matter.stringify(
      current.markdown,
      archivedFrontmatter,
    );
    const nextFrontmatter = {
      ...current.frontmatter,
      version: Number(current.frontmatter.version),
      status: "active",
      prev: "[[" + filename.replace(/\.md$/u, "") + "]]",
    };
    const activeEntries = current.semantics
      .filter((entry) => entry.status === "active")
      .map((entry) =>
        entry.text.replace(
          /\[\[#\^(e\d+)\]\]/gu,
          "[[" + filename.replace(/\.md$/u, "") + "#^$1]]",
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
      activeContent: matter.stringify(body, nextFrontmatter),
      archives: { ...this.staged.archives },
      createdArchive: { filename, content: archiveContent },
    };
    return this.snapshot;
  }
}
