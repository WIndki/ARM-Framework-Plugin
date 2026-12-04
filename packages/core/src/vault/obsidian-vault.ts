import {
  access,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { glob } from "tinyglobby";
import { z } from "zod";
import type { ArmConfig } from "@/config/arm-config";
import {
  ensureContained,
  hasErrorCode,
  normalizedPath,
  writeTextAtomic,
} from "@/fs/fs-utils";
import { type MemoryBlock, parseMemoryDocument } from "./memory-document";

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

const sessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]+$/);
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
    const match = block.id.match(new RegExp("^" + prefix + "(\\d+)$"));
    return match ? Math.max(maximum, Number(match[1])) : maximum;
  }, 0);
}

export class ObsidianVault {
  readonly workspaceRoot: string;
  readonly memoryDirectory: string;

  constructor(options: {
    readonly workspaceRoot: string;
    readonly memoryScope?: ArmConfig["memoryScope"];
    readonly sessionId?: string;
  }) {
    this.workspaceRoot = path.resolve(options.workspaceRoot);
    const scope = options.memoryScope ?? "workspace";
    if (scope === "session") {
      const sessionId = sessionIdSchema.parse(options.sessionId);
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

  async readSnapshot(): Promise<MemorySnapshot> {
    const activeContent = await readFile(this.activeFilename, "utf8");
    const filenames = (await readdir(this.memoryDirectory)).filter((name) =>
      /^memories_\d+\.md$/u.test(name),
    );
    const entries = await Promise.all(
      filenames.map(
        async (filename) =>
          [
            filename,
            await readFile(path.join(this.memoryDirectory, filename), "utf8"),
          ] as const,
      ),
    );
    return { activeContent, archives: Object.fromEntries(entries) };
  }

  parse(content: string) {
    return parseMemoryDocument(content);
  }

  async scanArchives(): Promise<ArchiveStats> {
    return this.scanArchivesForSnapshot(await this.readSnapshot());
  }

  scanArchivesForSnapshot(snapshot: MemorySnapshot): ArchiveStats {
    const filenames = Object.keys(snapshot.archives).sort((left, right) => {
      const leftNumber = Number(left.match(/\d+/u)?.[0] ?? 0);
      const rightNumber = Number(right.match(/\d+/u)?.[0] ?? 0);
      return leftNumber - rightNumber;
    });
    let maxEpisodicId = 0;
    let maxSemanticId = 0;
    for (const filename of [...filenames, "memories.md"]) {
      const content =
        filename === "memories.md"
          ? snapshot.activeContent
          : snapshot.archives[filename];
      if (content === undefined) continue;
      const document = parseMemoryDocument(content);
      maxEpisodicId = Math.max(
        maxEpisodicId,
        numberedId(document.episodics, "e"),
      );
      maxSemanticId = Math.max(
        maxSemanticId,
        numberedId(document.semantics, "s"),
      );
    }
    const last = filenames.reduce(
      (maximum, filename) =>
        Math.max(maximum, Number(filename.match(/\d+/u)?.[0] ?? 0)),
      0,
    );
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

  async resolveAsset(
    wikilink: string,
    stagedArchive?: { readonly filename: string; readonly content: string },
  ): Promise<string> {
    const rawTarget = stripWikilinkSuffix(wikilink.trim());
    if (!rawTarget) throw new RangeError("Wikilink target is empty");
    const archiveName = path.posix.basename(
      rawTarget.endsWith(".md") ? rawTarget : rawTarget + ".md",
    );
    if (/^memories_\d+\.md$/u.test(archiveName)) {
      const archiveTarget = path.resolve(
        this.memoryDirectory,
        rawTarget.endsWith(".md") ? rawTarget : rawTarget + ".md",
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
          throw Object.assign(new Error("Missing asset file: " + wikilink), {
            code: "MISSING_ASSET_FILE",
          });
      } catch (error) {
        if (hasErrorCode(error, "ENOENT"))
          throw Object.assign(new Error("Missing asset file: " + wikilink), {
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
        throw Object.assign(new Error("Missing asset file: " + wikilink), {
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
        throw Object.assign(new Error("Missing asset file: " + wikilink), {
          code: "MISSING_ASSET_FILE",
        });
      return memoryPath;
    } catch (error) {
      if (!hasErrorCode(error, "ENOENT")) throw error;
    }
    if (rawTarget.includes("/"))
      throw Object.assign(new Error("Missing asset file: " + wikilink), {
        code: "MISSING_ASSET_FILE",
      });
    const candidates = await glob("**/*", {
      cwd: this.workspaceRoot,
      absolute: false,
      onlyFiles: true,
      ignore: ["**/.git/**", "**/node_modules/**", "**/.arm/**"],
    }).then((files) =>
      files.filter((filename) => {
        const basename = path.basename(filename);
        return process.platform === "win32"
          ? basename.toLocaleLowerCase("en-US") ===
              rawTarget.toLocaleLowerCase("en-US")
          : basename === rawTarget;
      }),
    );
    if (candidates.length === 0)
      throw Object.assign(new Error("Missing asset file: " + wikilink), {
        code: "MISSING_ASSET_FILE",
      });
    if (candidates.length > 1)
      throw new Error(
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
