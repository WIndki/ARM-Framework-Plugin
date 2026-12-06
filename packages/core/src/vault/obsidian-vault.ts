import {
  access,
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { escapePath, glob } from "tinyglobby";
import { z } from "zod";
import type { ArmConfig } from "@/config/arm-config";
import {
  ensureContained,
  hasErrorCode,
  normalizedPath,
  workspaceGlobIgnore,
  writeTextAtomic,
} from "@/fs/fs-utils";
import { conflictError } from "@/types/http-error";
import { SessionIdSchema } from "@/types/request";
import {
  archiveFilenamePattern,
  archiveNumber,
  compareArchiveFilenames,
  type MemoryBlock,
  type ParsedMemoryDocument,
  parseMemoryDocument,
} from "./memory-document";

export interface MemorySnapshot {
  readonly activeContent: string;
  readonly archives: Readonly<Record<string, string>>;
  readonly createdArchive?: {
    readonly filename: string;
    readonly content: string;
  };
}

export interface ArchiveStats {
  readonly maxEpisodicId: number;
  readonly maxSemanticId: number;
  readonly nextArchiveFilename: string;
  readonly archiveFilenames: readonly string[];
}

interface ArchiveFileStamp {
  readonly ino: bigint;
  readonly birthtimeNs: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

function sameArchiveStamp(
  left: ArchiveFileStamp | undefined,
  right: ArchiveFileStamp,
): boolean {
  return (
    left !== undefined &&
    left.ino === right.ino &&
    left.birthtimeNs === right.birthtimeNs &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

function deepFreeze(value: unknown): void {
  if (value === null || typeof value !== "object" || Object.isFrozen(value))
    return;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
}

function parseCachedDocument(content: string): ParsedMemoryDocument {
  const document = parseMemoryDocument(content);
  deepFreeze(document);
  return document;
}

const activeTemplate = (trajectory?: string) =>
  "---\nversion: 0\nstatus: active\ntrajectory: " +
  (trajectory === undefined ? "[]" : JSON.stringify(trajectory)) +
  "\n---\n\n## Episodic\n\n## Semantic\n";

function stripWikilinkSuffix(target: string): string {
  const alias = target.split("|", 1)[0] ?? target;
  return (alias.split("#", 1)[0] ?? alias).replaceAll("\\", "/");
}

function numberedId(blocks: readonly MemoryBlock[], prefix: "e" | "s"): number {
  return blocks.reduce((maximum, block) => {
    const match = block.id.match(new RegExp(`^${prefix}(\\d+)$`));
    return match ? Math.max(maximum, Number(match[1])) : maximum;
  }, 0);
}

export class ObsidianVault {
  readonly workspaceRoot: string;
  readonly memoryDirectory: string;
  private readonly archives = new Map<
    string,
    {
      stamp: ArchiveFileStamp;
      content: string;
      document?: ParsedMemoryDocument;
    }
  >();
  private active?: { content: string; document: ParsedMemoryDocument };

  constructor(options: {
    readonly workspaceRoot: string;
    readonly memoryScope?: ArmConfig["memoryScope"];
    readonly sessionId?: string;
  }) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    const scope = options.memoryScope ?? "workspace";
    if (scope === "session") {
      const sessionId = SessionIdSchema.parse(options.sessionId);
      this.memoryDirectory = path.join(
        this.workspaceRoot,
        ".arm",
        "sessions",
        sessionId,
      );
    } else {
      this.memoryDirectory = path.join(this.workspaceRoot, ".arm");
    }
    ensureContained(this.workspaceRoot, this.memoryDirectory);
  }

  get activeFilename(): string {
    return path.join(this.memoryDirectory, "memories.md");
  }

  async initialize(trajectory?: string): Promise<string> {
    z.string().min(1).optional().parse(trajectory);
    await mkdir(this.memoryDirectory, { recursive: true });
    try {
      await writeFile(this.activeFilename, activeTemplate(trajectory), {
        flag: "wx",
      });
    } catch (error) {
      if (!hasErrorCode(error, "EEXIST")) throw error;
      await access(this.activeFilename);
    }
    return this.activeFilename;
  }

  readActiveContent(): Promise<string> {
    return readFile(this.activeFilename, "utf8");
  }

  async listArchiveFilenames(): Promise<string[]> {
    const filenames = (
      await readdir(this.memoryDirectory, { withFileTypes: true })
    )
      .filter(
        (entry) => entry.isFile() && archiveFilenamePattern.test(entry.name),
      )
      .map((entry) => entry.name)
      .sort(compareArchiveFilenames);
    const present = new Set(filenames);
    for (const filename of this.archives.keys())
      if (!present.has(filename)) this.archives.delete(filename);
    return filenames;
  }

  async readSnapshot(): Promise<MemorySnapshot> {
    const activeContent = await this.readActiveContent();
    const filenames = await this.listArchiveFilenames();
    const entries = await Promise.all(
      filenames.map(
        async (filename) =>
          [filename, await this.readArchiveContent(filename)] as const,
      ),
    );
    return { activeContent, archives: Object.fromEntries(entries) };
  }

  async readArchiveContent(filename: string): Promise<string> {
    if (!archiveFilenamePattern.test(filename))
      throw new RangeError("Invalid archive filename");
    const archivePath = path.join(this.memoryDirectory, filename);
    const current = await stat(archivePath, { bigint: true }).catch(
      (cause: unknown) => {
        if (hasErrorCode(cause, "ENOENT")) this.archives.delete(filename);
        throw cause;
      },
    );
    const cached = this.archives.get(filename);
    // 比较文件身份与修改时间，确保提交前可以识别外部改动。
    if (cached && sameArchiveStamp(cached.stamp, current))
      return cached.content;
    const file = await open(archivePath, "r");
    try {
      const stamp = await file.stat({ bigint: true });
      const content = await file.readFile("utf8");
      if (!sameArchiveStamp(stamp, await file.stat({ bigint: true })))
        throw new Error(`Archive changed while reading: ${filename}`);
      const prior = this.archives.get(filename);
      this.archives.set(
        filename,
        prior?.content === content ? { ...prior, stamp } : { stamp, content },
      );
      return content;
    } finally {
      await file.close();
    }
  }

  parse(content: string, filename = "memories.md"): ParsedMemoryDocument {
    if (filename === "memories.md") {
      if (this.active?.content === content) return this.active.document;
      const document = parseCachedDocument(content);
      this.active = { content, document };
      return document;
    }
    const archive = this.archives.get(filename);
    if (archive?.content !== content) return parseMemoryDocument(content);
    archive.document ??= parseCachedDocument(content);
    return archive.document;
  }

  async scanArchives(): Promise<ArchiveStats> {
    return this.scanArchivesForSnapshot(await this.readSnapshot());
  }

  scanArchivesForSnapshot(snapshot: MemorySnapshot): ArchiveStats {
    const filenames = Object.keys(snapshot.archives).sort(
      compareArchiveFilenames,
    );
    let maxEpisodicId = 0;
    let maxSemanticId = 0;
    for (const filename of [...filenames, "memories.md"]) {
      const content =
        filename === "memories.md"
          ? snapshot.activeContent
          : snapshot.archives[filename];
      if (content === undefined) continue;
      const document = this.parse(content, filename);
      maxEpisodicId = Math.max(
        maxEpisodicId,
        numberedId(document.episodics, "e"),
      );
      maxSemanticId = Math.max(
        maxSemanticId,
        numberedId(document.semantics, "s"),
      );
    }
    const last = archiveNumber(filenames.at(-1) ?? "");
    const next = last + 1;
    return {
      maxEpisodicId,
      maxSemanticId,
      nextArchiveFilename:
        "memories_" +
        String(next).padStart(next > 999 ? String(next).length : 3, "0") +
        ".md",
      archiveFilenames: filenames,
    };
  }

  assetResolver(stagedArchive?: MemorySnapshot["createdArchive"]) {
    const cache = new Map<string, Promise<string>>();
    return (wikilink: string) => {
      const target = stripWikilinkSuffix(wikilink.trim());
      let resolved = cache.get(target);
      if (!resolved) {
        resolved = this.resolveAsset(wikilink, stagedArchive);
        cache.set(target, resolved);
      }
      return resolved;
    };
  }

  async resolveAsset(
    wikilink: string,
    stagedArchive?: { readonly filename: string; readonly content: string },
  ): Promise<string> {
    const rawTarget = stripWikilinkSuffix(wikilink.trim());
    if (!rawTarget) throw new RangeError("Wikilink target is empty");
    const markdownTarget = rawTarget.endsWith(".md")
      ? rawTarget
      : `${rawTarget}.md`;
    const archiveName = path.posix.basename(markdownTarget);
    if (archiveFilenamePattern.test(archiveName)) {
      const memoryDirRel = path
        .relative(this.workspaceRoot, this.memoryDirectory)
        .replaceAll("\\", "/");
      const archiveTarget = path.resolve(
        rawTarget.startsWith(`${memoryDirRel}/`)
          ? this.workspaceRoot
          : this.memoryDirectory,
        markdownTarget,
      );
      const archive = rawTarget.includes("/")
        ? ensureContained(this.memoryDirectory, archiveTarget)
        : path.join(this.memoryDirectory, archiveName);
      if (
        stagedArchive?.filename === path.basename(archive) &&
        normalizedPath(archive) ===
          normalizedPath(
            path.join(this.memoryDirectory, stagedArchive.filename),
          )
      )
        return archive;
      try {
        if (!(await stat(archive)).isFile())
          throw Object.assign(new Error(`Missing asset file: ${wikilink}`), {
            code: "MISSING_ASSET_FILE",
          });
      } catch (error) {
        if (hasErrorCode(error, "ENOENT"))
          throw Object.assign(new Error(`Missing asset file: ${wikilink}`), {
            code: "MISSING_ASSET_FILE",
          });
        throw error;
      }
      return archive;
    }
    const workspacePath = path.resolve(this.workspaceRoot, rawTarget);
    if (normalizedPath(workspacePath) === normalizedPath(this.memoryDirectory))
      throw new RangeError("Wikilink does not identify a file");
    try {
      const contained = ensureContained(this.workspaceRoot, workspacePath);
      if (!(await stat(contained)).isFile())
        throw Object.assign(new Error(`Missing asset file: ${wikilink}`), {
          code: "MISSING_ASSET_FILE",
        });
      return contained;
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
    const memoryPath = path.resolve(this.memoryDirectory, rawTarget);
    try {
      ensureContained(this.memoryDirectory, memoryPath);
      if (!(await stat(memoryPath)).isFile())
        throw Object.assign(new Error(`Missing asset file: ${wikilink}`), {
          code: "MISSING_ASSET_FILE",
        });
      return memoryPath;
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
    if (rawTarget.includes("/"))
      throw Object.assign(new Error(`Missing asset file: ${wikilink}`), {
        code: "MISSING_ASSET_FILE",
      });
    const candidates = await glob(`**/${escapePath(rawTarget)}`, {
      cwd: this.workspaceRoot,
      caseSensitiveMatch: process.platform !== "win32",
      absolute: false,
      onlyFiles: true,
      ignore: [...workspaceGlobIgnore, "**/.arm/**"],
    });
    if (candidates.length === 0)
      throw Object.assign(new Error(`Missing asset file: ${wikilink}`), {
        code: "MISSING_ASSET_FILE",
      });
    if (candidates.length > 1)
      throw conflictError(
        "AMBIGUOUS_ASSET_FILE",
        "Ambiguous asset file " +
          wikilink +
          ": " +
          candidates.sort().join(", "),
      );
    return ensureContained(
      this.workspaceRoot,
      path.resolve(this.workspaceRoot, candidates[0] as string),
    );
  }

  async commitSnapshot(snapshot: MemorySnapshot): Promise<void> {
    await mkdir(this.memoryDirectory, { recursive: true });
    const archivePath =
      snapshot.createdArchive === undefined
        ? undefined
        : path.join(this.memoryDirectory, snapshot.createdArchive.filename);
    let archiveCreated = false;
    try {
      if (archivePath && snapshot.createdArchive) {
        await writeTextAtomic(
          ensureContained(this.memoryDirectory, archivePath),
          snapshot.createdArchive.content,
          { replace: false },
        );
        archiveCreated = true;
      }
      await writeTextAtomic(this.activeFilename, snapshot.activeContent);
    } catch (cause) {
      if (archiveCreated && archivePath)
        await rm(archivePath, { force: true }).catch(() => {});
      throw cause;
    }
  }
}
