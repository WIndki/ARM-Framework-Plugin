import { z } from "zod";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import type {
  SemanticChange,
  VerificationError,
  VerificationResult,
} from "@/types/domain";
import {
  compareArchiveFilenames,
  localizeActiveMemoryLinks,
  type MemoryBlock,
  normalizeSemanticText,
  type ParsedMemoryDocument,
} from "@/vault/memory-document";
import type { MemorySnapshot, ObsidianVault } from "@/vault/obsidian-vault";

const frontmatterSchema = z.strictObject({
  version: z.int().nonnegative(),
  status: z.enum(["active", "archived"]),
  prev: z.string().optional(),
  // 初始空模板允许 trajectory 为 []，首次提交由 ArmHarness 写入真实 sourceId。
  trajectory: z.union([z.string().min(1), z.array(z.string().min(1))]),
});
const anchorLink = /^(?:([^#]+))?#(\^[es]\d+)$/u;
const blockId = /^[es][1-9]\d*$/u;
const conflictMarker = /^(?:<{7}|={7}|>{7})(?:\s|$)/mu;

interface ParsedFile {
  readonly name: string;
  readonly content: string;
  readonly document: ParsedMemoryDocument;
}

interface BlockEntry {
  readonly file: ParsedFile;
  readonly block: MemoryBlock;
  readonly section: "episodic" | "semantic";
}

function error(
  code: VerificationError["code"],
  message: string,
  file?: string,
  blockId?: string,
): VerificationError {
  return {
    code,
    message,
    ...(file === undefined ? {} : { file }),
    ...(blockId === undefined ? {} : { blockId }),
  };
}

function collectFiles(
  vault: ObsidianVault,
  snapshot: MemorySnapshot,
  previous: readonly ParsedFile[] = [],
): ParsedFile[] {
  const cached = new Map(previous.map((file) => [file.name, file]));
  const archives = Object.entries(snapshot.archives)
    .map(([name, content]) => ({ name, content }))
    .sort((left, right) => compareArchiveFilenames(left.name, right.name));
  if (snapshot.createdArchive)
    archives.push({
      name: snapshot.createdArchive.filename,
      content: snapshot.createdArchive.content,
    });
  return [
    ...archives,
    { name: "memories.md", content: snapshot.activeContent },
  ].map(({ name, content }) => {
    const prior = cached.get(name);
    return prior?.content === content
      ? prior
      : {
          name,
          content,
          document: vault.parse(content, name),
        };
  });
}

function maximumId(files: readonly ParsedFile[], prefix: "e" | "s"): number {
  return files.reduce((maximum, file) => {
    const blocks =
      prefix === "e" ? file.document.episodics : file.document.semantics;
    for (const block of blocks)
      maximum = Math.max(maximum, Number(block.id.slice(1)));
    return maximum;
  }, 0);
}

function sameProvenance(before: MemoryBlock, after: MemoryBlock): boolean {
  const refs = (block: MemoryBlock) =>
    block.trajectoryRefs
      .map((ref) =>
        JSON.stringify([
          ref.source,
          ref.startUnit,
          ref.endUnit ?? ref.startUnit,
        ]),
      )
      .sort();
  const links = (block: MemoryBlock) =>
    block.wikilinks
      .map((link) => {
        const target = (link.target.split("|", 1)[0] ?? link.target).trim();
        return {
          embed: link.embed,
          target: target.replace(
            /^memories(?:_\d+)?(?:\.md)?(#\^[es]\d+)$/u,
            "$1",
          ),
        };
      })
      .filter(({ target }) => !/^#\^s\d+$/u.test(target))
      .map(({ embed, target }) => JSON.stringify([embed, target]))
      .sort();
  const beforeLinks = links(before);
  const afterLinks = links(after);
  const beforeRefs = refs(before);
  const afterRefs = refs(after);
  return (
    beforeLinks.length === afterLinks.length &&
    beforeLinks.every((value, index) => value === afterLinks[index]) &&
    beforeRefs.length === afterRefs.length &&
    beforeRefs.every((value, index) => value === afterRefs[index])
  );
}

function collectBlocks(files: readonly ParsedFile[]): BlockEntry[] {
  return files.flatMap((file) => [
    ...file.document.episodics.map((block) => ({
      file,
      block,
      section: "episodic" as const,
    })),
    ...file.document.semantics.map((block) => ({
      file,
      block,
      section: "semantic" as const,
    })),
  ]);
}

function blockCounts(entries: readonly BlockEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const { block } of entries)
    counts.set(block.id, (counts.get(block.id) ?? 0) + 1);
  return counts;
}

function sameDocumentBlocks(
  before: ParsedMemoryDocument,
  after: ParsedMemoryDocument,
): boolean {
  const sameBlocks = (
    left: readonly MemoryBlock[],
    right: readonly MemoryBlock[],
  ) =>
    left.length === right.length &&
    left.every((block, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        block.id === candidate.id &&
        localizeActiveMemoryLinks(block.text) === candidate.text &&
        block.status === candidate.status
      );
    });
  return (
    sameBlocks(before.episodics, after.episodics) &&
    sameBlocks(before.semantics, after.semantics)
  );
}

export class ProvenanceVerifier {
  constructor(readonly vault: ObsidianVault) {}

  async verify(
    committedSnapshot: MemorySnapshot,
    stagedSnapshot: MemorySnapshot,
    readers: readonly NativeTrajectoryReader[] = [],
    options?: { mode?: "diff" | "snapshot" },
  ): Promise<VerificationResult> {
    const snapshotMode = options?.mode === "snapshot";
    const errors: VerificationError[] = [];
    const add = (item: VerificationError) => {
      if (
        !errors.some(
          (existing) =>
            existing.code === item.code &&
            existing.file === item.file &&
            existing.blockId === item.blockId,
        )
      )
        errors.push(item);
    };
    let committedFiles: ParsedFile[];
    let stagedFiles: ParsedFile[];
    try {
      committedFiles = collectFiles(this.vault, committedSnapshot);
      stagedFiles =
        stagedSnapshot === committedSnapshot
          ? committedFiles
          : collectFiles(this.vault, stagedSnapshot, committedFiles);
    } catch (cause) {
      add(
        error(
          "MALFORMED_SECTION_STRUCTURE",
          `A memory document could not be parsed: ${String(cause)}`,
        ),
      );
      return { valid: false, errors };
    }
    const committedActive = committedFiles.find(
      (file) => file.name === "memories.md",
    );
    const stagedActive = stagedFiles.find(
      (file) => file.name === "memories.md",
    );
    if (!committedActive || !stagedActive) {
      add(
        error(
          "MALFORMED_SECTION_STRUCTURE",
          "The active memory file is missing",
        ),
      );
      return { valid: false, errors };
    }

    const committedBlocks = collectBlocks(committedFiles);
    const stagedBlocks = collectBlocks(stagedFiles);
    const committedCounts = blockCounts(committedBlocks);
    const previousById = new Map<string, MemoryBlock>();
    for (const { block } of committedBlocks) previousById.set(block.id, block);

    this.validateFrontmatterAndArchives(
      committedSnapshot,
      stagedSnapshot,
      committedActive,
      stagedActive,
      stagedFiles,
      add,
    );
    this.validateBlocksAndImmutability(
      stagedSnapshot,
      committedFiles,
      stagedFiles,
      committedActive,
      stagedBlocks,
      committedBlocks,
      committedCounts,
      previousById,
      snapshotMode,
      add,
    );
    await this.validateReferencesAndGrounding(
      stagedSnapshot,
      stagedBlocks,
      previousById,
      readers,
      snapshotMode,
      add,
    );
    if (errors.length > 0) return { valid: false, errors };
    return {
      valid: true,
      errors: [],
      semanticChanges: this.extractSemanticChanges(
        stagedActive,
        previousById,
        stagedSnapshot.createdArchive !== undefined,
      ),
    };
  }

  private validateFrontmatterAndArchives(
    committedSnapshot: MemorySnapshot,
    stagedSnapshot: MemorySnapshot,
    committedActive: ParsedFile,
    stagedActive: ParsedFile,
    stagedFiles: readonly ParsedFile[],
    add: (item: VerificationError) => void,
  ): void {
    const committedMeta = frontmatterSchema.safeParse(
      committedActive.document.frontmatter,
    );
    const stagedMeta = frontmatterSchema.safeParse(
      stagedActive.document.frontmatter,
    );
    const archive = stagedSnapshot.createdArchive;
    if (
      !committedMeta.success ||
      !stagedMeta.success ||
      stagedMeta.data.status !== "active" ||
      stagedMeta.data.version !== committedMeta.data.version ||
      (!archive &&
        committedMeta.data.prev !== undefined &&
        stagedMeta.data.prev !== committedMeta.data.prev)
    )
      add(
        error(
          "INVALID_FRONTMATTER",
          "Active memory frontmatter or version is invalid",
          "memories.md",
        ),
      );
    for (const [filename, content] of Object.entries(
      committedSnapshot.archives,
    )) {
      if (stagedSnapshot.archives[filename] !== content)
        add(
          error(
            "ARCHIVE_IMMUTABLE",
            "A committed archive was changed or removed",
            filename,
          ),
        );
    }
    for (const filename of Object.keys(stagedSnapshot.archives)) {
      if (!(filename in committedSnapshot.archives))
        add(
          error(
            "ARCHIVE_IMMUTABLE",
            "A new archive must be created through the rollover snapshot",
            filename,
          ),
        );
    }
    for (const [index, file] of stagedFiles.entries()) {
      const metadata = frontmatterSchema.safeParse(file.document.frontmatter);
      if (
        file.name !== "memories.md" &&
        (!metadata.success || metadata.data.status !== "archived")
      )
        add(
          error(
            "INVALID_FRONTMATTER",
            "Archive frontmatter status must be archived",
            file.name,
          ),
        );
      const previous = stagedFiles[index - 1];
      const expectedPrev =
        previous && `[[${previous.name.replace(/\.md$/u, "")}]]`;
      if (metadata.success && metadata.data.prev !== expectedPrev)
        add(
          error(
            "INVALID_FRONTMATTER",
            "prev must reference the preceding archive in the ordered memory files",
            file.name,
          ),
        );
    }
    if (archive) {
      const created = stagedFiles.find(
        (file) => file.name === archive.filename,
      );
      if (archive.filename in committedSnapshot.archives)
        add(
          error(
            "ARCHIVE_IMMUTABLE",
            "A staged archive would overwrite a committed archive",
            archive.filename,
          ),
        );
      if (
        created &&
        (created.document.frontmatter.prev !==
          committedActive.document.frontmatter.prev ||
          !sameDocumentBlocks(committedActive.document, created.document))
      )
        add(
          error(
            "ARCHIVE_IMMUTABLE",
            "A staged archive must preserve the committed blocks and prev link",
            archive.filename,
          ),
        );
    }
  }

  private validateBlocksAndImmutability(
    stagedSnapshot: MemorySnapshot,
    committedFiles: readonly ParsedFile[],
    stagedFiles: readonly ParsedFile[],
    committedActive: ParsedFile,
    stagedBlocks: readonly BlockEntry[],
    committedBlocks: readonly BlockEntry[],
    committedCounts: ReadonlyMap<string, number>,
    previousById: ReadonlyMap<string, MemoryBlock>,
    snapshotMode: boolean,
    add: (item: VerificationError) => void,
  ): void {
    const rollover = stagedSnapshot.createdArchive !== undefined;
    const byFileAndId = new Map(
      stagedBlocks.map((entry) => [
        JSON.stringify([entry.file.name, entry.block.id]),
        entry,
      ]),
    );
    const stagedCounts = blockCounts(stagedBlocks);
    const perFileCounts = new Map<ParsedFile, Map<string, number>>();
    const precedingFile = new Map(
      stagedFiles.map((file, index) => [file, stagedFiles[index - 1]]),
    );
    const previouslyActive = new Set(
      committedActive.document.semantics
        .filter((block) => block.status === "active")
        .map(({ id }) => id),
    );
    if (rollover)
      for (const id of previouslyActive)
        if (!byFileAndId.has(JSON.stringify(["memories.md", id])))
          add(
            error(
              "SEMANTIC_DELETION_FORBIDDEN",
              "An active Semantic block must carry forward on rollover",
              "memories.md",
              id,
            ),
          );
    const maxE = snapshotMode ? 0 : maximumId(committedFiles, "e");
    const maxS = snapshotMode ? 0 : maximumId(committedFiles, "s");
    const newE: number[] = [];
    const newS: number[] = [];
    const seen = new Map<string, BlockEntry>();
    for (const { file, block, section } of stagedBlocks) {
      let fileCounts = perFileCounts.get(file);
      if (!fileCounts) {
        fileCounts = new Map();
        perFileCounts.set(file, fileCounts);
      }
      const fileCount = (fileCounts.get(block.id) ?? 0) + 1;
      fileCounts.set(block.id, fileCount);
      const old = previousById.get(block.id);
      const oldCount = committedCounts.get(block.id) ?? 0;
      const count = stagedCounts.get(block.id) ?? 0;
      const maxCount =
        section === "semantic"
          ? Math.max(
              1,
              oldCount + Number(rollover && previouslyActive.has(block.id)),
            )
          : 1;
      const previous = seen.get(block.id);
      const inherited =
        previous !== undefined &&
        section === "semantic" &&
        previous.file === precedingFile.get(file) &&
        previous.block.status === "active" &&
        file.document.frontmatter.prev ===
          `[[${previous.file.name.replace(/\.md$/u, "")}]]` &&
        sameProvenance(previous.block, block) &&
        normalizeSemanticText(previous.block.text) ===
          normalizeSemanticText(block.text);
      if (
        fileCount > 1 ||
        (!snapshotMode && count > maxCount) ||
        (snapshotMode && previous !== undefined && !inherited)
      )
        add(
          error(
            "DUPLICATE_BLOCK_ID",
            "Block ID is duplicated",
            file.name,
            block.id,
          ),
        );
      if (snapshotMode) {
        if (!blockId.test(block.id))
          add(
            error(
              "MALFORMED_SECTION_STRUCTURE",
              "Invalid block ID",
              file.name,
              block.id,
            ),
          );
        seen.set(block.id, { file, block, section });
      } else if (old === undefined) {
        const number = Number(block.id.slice(1));
        (section === "episodic" ? newE : newS).push(number);
      } else if (
        section === "episodic" &&
        block.text !==
          (file.name === stagedSnapshot.createdArchive?.filename
            ? localizeActiveMemoryLinks(old.text)
            : old.text)
      ) {
        add(
          error(
            "EPISODIC_MUTATION_FORBIDDEN",
            "A committed Episodic block was modified",
            file.name,
            block.id,
          ),
        );
      } else if (
        section === "semantic" &&
        file.name === "memories.md" &&
        old.text !== block.text &&
        (!sameProvenance(old, block) ||
          normalizeSemanticText(old.text) !== normalizeSemanticText(block.text))
      ) {
        add(
          error(
            "SEMANTIC_MUTATION_FORBIDDEN",
            "A Semantic block changed beyond a status revision",
            file.name,
            block.id,
          ),
        );
      }
      if (conflictMarker.test(block.text))
        add(
          error(
            "MALFORMED_SECTION_STRUCTURE",
            "Unresolved diff conflict marker",
            file.name,
            block.id,
          ),
        );
    }

    for (const { file, block } of committedBlocks) {
      const targetFile =
        rollover && file.name === "memories.md"
          ? stagedSnapshot.createdArchive?.filename
          : file.name;
      const found = byFileAndId.get(JSON.stringify([targetFile, block.id]));
      const expectedText =
        rollover && file.name === "memories.md"
          ? localizeActiveMemoryLinks(block.text)
          : block.text;
      if (
        block.id.startsWith("e") &&
        (!found || found.block.text !== expectedText)
      )
        add(
          error(
            "EPISODIC_MUTATION_FORBIDDEN",
            "A committed Episodic block was removed or modified",
            targetFile ?? file.name,
            block.id,
          ),
        );
      if (block.id.startsWith("s") && !found)
        add(
          error(
            "SEMANTIC_DELETION_FORBIDDEN",
            "A committed Semantic block was removed",
            targetFile ?? file.name,
            block.id,
          ),
        );
    }
    if (
      newE.some(
        (number, index) =>
          number <= maxE || (index > 0 && number <= (newE[index - 1] ?? 0)),
      ) ||
      newS.some(
        (number, index) =>
          number <= maxS || (index > 0 && number <= (newS[index - 1] ?? 0)),
      ) ||
      new Set(newE).size !== newE.length ||
      new Set(newS).size !== newS.length
    )
      add(
        error(
          "DUPLICATE_BLOCK_ID",
          "New block IDs must be unique and exceed the global committed maximum",
        ),
      );

    for (const file of stagedFiles) {
      const headings = file.document.headings;
      const reasons: string[] = [];
      if (headings.filter((heading) => heading === "Episodic").length !== 1)
        reasons.push("Missing or duplicate ## Episodic heading");
      if (headings.filter((heading) => heading === "Semantic").length !== 1)
        reasons.push("Missing or duplicate ## Semantic heading");
      reasons.push(...file.document.malformedDetails);
      if (reasons.length === 0 && file.document.malformedSections.length > 0)
        reasons.push(
          `Malformed sections: ${file.document.malformedSections.join(", ")}`,
        );
      if (
        file.document.frontmatter.prev !== undefined &&
        !headings.includes("Archive Index")
      )
        reasons.push("Missing ## Archive Index heading when prev is set");
      if (conflictMarker.test(file.content))
        reasons.push("Conflict markers remain in Markdown content");
      if (reasons.length > 0)
        add(
          error("MALFORMED_SECTION_STRUCTURE", reasons.join("; "), file.name),
        );
    }
  }

  private async validateReferencesAndGrounding(
    stagedSnapshot: MemorySnapshot,
    stagedBlocks: readonly BlockEntry[],
    previousById: ReadonlyMap<string, MemoryBlock>,
    readers: readonly NativeTrajectoryReader[],
    snapshotMode: boolean,
    add: (item: VerificationError) => void,
  ): Promise<void> {
    const readerBySource = new Map(
      readers.map((reader) => [reader.sourceId, reader]),
    );
    const resolveAsset = this.vault.assetResolver(
      stagedSnapshot.createdArchive,
    );
    const anchors = new Set(
      stagedBlocks.map(({ file, block }) =>
        JSON.stringify([file.name.replace(/\.md$/u, ""), block.id]),
      ),
    );
    for (const { file, block } of stagedBlocks) {
      const previous = previousById.get(block.id);
      const frozen = file.name !== "memories.md";
      // 快照模式重新校验活动条目，轨迹范围校验依赖可用的 reader。
      const referencesAlreadyValidated =
        !snapshotMode &&
        previous !== undefined &&
        (previous.text === block.text ||
          (block.id.startsWith("s") && sameProvenance(previous, block)));
      if (block.id.startsWith("e") && block.trajectoryRefs.length === 0)
        add(
          error(
            "MISSING_TRAJECTORY_REF",
            "Episodic blocks require at least one trajectory reference",
            file.name,
            block.id,
          ),
        );
      for (const ref of block.trajectoryRefs) {
        if (
          !Number.isSafeInteger(ref.startUnit) ||
          ref.startUnit < 1 ||
          (ref.endUnit !== undefined &&
            (!Number.isSafeInteger(ref.endUnit) || ref.endUnit < ref.startUnit))
        ) {
          add(
            error(
              "BROKEN_TRAJECTORY_REF",
              "Trajectory reference has an invalid unit range",
              file.name,
              block.id,
            ),
          );
          continue;
        }
        if (frozen || referencesAlreadyValidated) continue;
        const reader = readerBySource.get(ref.source);
        if (!reader) {
          if (snapshotMode) continue;
          const available = readers.map((item) => item.sourceId).join(", ");
          add(
            error(
              "MISSING_TRAJECTORY_REF",
              `No trajectory reader is registered for ${ref.source}${available ? ` (use exact registered source ID: ${available})` : ""}`,
              file.name,
              block.id,
            ),
          );
          continue;
        }
        const result = await reader.validateRef({
          source: ref.source,
          startUnit: ref.startUnit,
          ...(ref.endUnit === undefined ? {} : { endUnit: ref.endUnit }),
        });
        if (!result.valid)
          add(
            error(
              "BROKEN_TRAJECTORY_REF",
              result.reason ?? "Trajectory reference is invalid",
              file.name,
              block.id,
            ),
          );
      }
      for (const link of block.wikilinks) {
        const target = (link.target.split("|", 1)[0] ?? link.target).trim();
        const anchor = target.match(anchorLink);
        if (anchor) {
          const fileTarget = (anchor[1] || file.name).replace(/\.md$/u, "");
          const found = anchors.has(
            JSON.stringify([fileTarget, anchor[2]?.slice(1)]),
          );
          if (!found)
            add(
              error(
                "BROKEN_ANCHOR_REF",
                "Wikilink references a missing memory anchor",
                file.name,
                block.id,
              ),
            );
          continue;
        }
        const fragment = target.lastIndexOf("#");
        if (fragment >= 0) {
          const base = target.slice(0, fragment);
          const suffix = target.slice(fragment + 1);
          if (/^\^[es]\d+$/u.test(suffix)) {
            add(
              error(
                "BROKEN_ANCHOR_REF",
                "Wikilink references an invalid memory anchor",
                file.name,
                block.id,
              ),
            );
            continue;
          }
          if (!base || /\.md$/iu.test(base) || !/\.[^/]+$/u.test(base))
            continue;
        }
        if (frozen || referencesAlreadyValidated) continue;
        try {
          await resolveAsset(link.target);
        } catch (cause) {
          add(error("MISSING_ASSET_FILE", String(cause), file.name, block.id));
        }
      }
      if (
        block.id.startsWith("s") &&
        (snapshotMode ? !frozen : previous === undefined)
      ) {
        const grounded =
          block.trajectoryRefs.length > 0 ||
          block.wikilinks.some((link) =>
            /#\^e[1-9]\d*\s*(?:\||$)/u.test(link.target),
          );
        if (!grounded)
          add(
            error(
              "UNGROUNDED_SEMANTIC_ENTRY",
              "A Semantic block requires a trajectory citation or Episodic source",
              file.name,
              block.id,
            ),
          );
      }
    }
  }

  private extractSemanticChanges(
    stagedActive: ParsedFile,
    previousById: ReadonlyMap<string, MemoryBlock>,
    rollover: boolean,
  ): SemanticChange[] {
    return stagedActive.document.semantics.flatMap((block) => {
      const previous = previousById.get(block.id);
      if (!previous)
        return [
          { id: block.id, status: block.status ?? "active", text: block.text },
        ];
      const unchanged =
        previous.text === block.text ||
        (rollover &&
          normalizeSemanticText(previous.text) ===
            normalizeSemanticText(block.text) &&
          (previous.status ?? "active") === (block.status ?? "active") &&
          sameProvenance(previous, block));
      if (unchanged) return [];
      return [
        {
          id: block.id,
          status: block.status ?? "active",
          text: block.text,
          ...(previous.status === undefined
            ? {}
            : { previousStatus: previous.status }),
        },
      ];
    });
  }
}
