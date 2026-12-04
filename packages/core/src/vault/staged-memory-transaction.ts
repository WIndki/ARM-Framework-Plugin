import { applyPatch } from "diff";
import matter from "gray-matter";
import { z } from "zod";
import { parseMemoryDocument } from "./memory-document";
import type { MemorySnapshot, ObsidianVault } from "./obsidian-vault";

const hunkSchema = z.strictObject({
  oldStart: z.int().nonnegative(),
  oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  lines: z.array(z.string()),
});

const patchInputSchema = z.strictObject({
  targetFile: z.string().min(1),
  mode: z.literal("patch"),
  patch: z
    .strictObject({
      oldFileName: z.string(),
      newFileName: z.string(),
      oldHeader: z.string().optional(),
      newHeader: z.string().optional(),
      hunks: z.array(hunkSchema).min(1),
    })
    .optional(),
  hunks: z.array(hunkSchema).min(1).optional(),
});

const rolloverInputSchema = z.strictObject({
  targetFile: z.literal("memories.md"),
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
    const target = z.string().min(1).parse(input.targetFile);
    if (target !== "memories.md") {
      const isArchive = /^memories_\d+\.md$/u.test(target);
      if (
        isArchive &&
        (target in this.staged.archives ||
          target === this.staged.createdArchive?.filename)
      ) {
        throw Object.assign(
          new Error("Frozen archive cannot be modified: " + target),
          { code: "ARCHIVE_IMMUTABLE" },
        );
      }
      throw new Error("Only memories.md can be edited in a staged transaction");
    }
    if (input.mode === "rollover") {
      return this.rolloverArchive(rolloverInputSchema.parse(input));
    }
    this.applyLocalPatch(patchInputSchema.parse(input));
    return this.snapshot;
  }

  private applyLocalPatch(input: z.infer<typeof patchInputSchema>): void {
    if (input.patch === undefined && input.hunks === undefined) {
      throw new TypeError(
        "A unified diff or at least one diff hunk is required",
      );
    }
    const patch =
      input.patch === undefined
        ? {
            oldFileName: input.targetFile,
            newFileName: input.targetFile,
            oldHeader: "",
            newHeader: "",
            hunks: input.hunks ?? [],
          }
        : {
            ...input.patch,
            oldHeader: input.patch.oldHeader ?? "",
            newHeader: input.patch.newHeader ?? "",
          };
    const updated = applyPatch(this.staged.activeContent, patch);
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
