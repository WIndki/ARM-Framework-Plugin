import { Buffer } from "node:buffer";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { glob } from "tinyglobby";
import { z } from "zod";
import {
  ensureContained,
  hasErrorCode,
  isContained,
  normalizedPath,
  workspaceGlobIgnore,
} from "@/fs/fs-utils";
import { TrajectoryTextLimitError } from "@/trajectory/jsonl-reader";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import type {
  StagedMemoryOperation,
  StagedMemoryTransaction,
} from "@/vault/staged-memory-transaction";

const nonempty = z.string().min(1);
const line = z.int().positive();
export const ReadFileSchema = z
  .strictObject({
    path: nonempty,
    startLine: line.optional(),
    endLine: line.optional(),
  })
  .refine(
    ({ startLine, endLine }) =>
      startLine === undefined || endLine === undefined || startLine <= endLine,
  );
export const GrepSchema = z.strictObject({
  pattern: nonempty,
  path: nonempty.optional(),
  glob: nonempty.optional(),
  maxResults: line.max(1000).optional(),
});
export const GlobSchema = z.strictObject({
  pattern: nonempty,
  cwd: nonempty.optional(),
});
export type ReadFileInput = z.infer<typeof ReadFileSchema>;
export type GrepInput = z.infer<typeof GrepSchema>;
export type GlobInput = z.infer<typeof GlobSchema>;
export type ReadFileResult =
  | { type: "text"; text: string }
  | { type: "image"; data: Uint8Array; mediaType: string };

const imageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
]);

const maxTextBytes = 2 * 1024 * 1024;

async function boundedText(filename: string): Promise<string | undefined> {
  const file = await open(filename, "r");
  try {
    const { size } = await file.stat();
    if (size > maxTextBytes) return undefined;
    const buffer = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        offset,
        Math.min(
          buffer.length - offset,
          offset < 8192 ? 8192 - offset : maxTextBytes,
        ),
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
      if (buffer.subarray(0, Math.min(offset, 8192)).includes(0))
        return undefined;
    }
    return offset > maxTextBytes
      ? undefined
      : buffer.toString("utf8", 0, offset);
  } finally {
    await file.close();
  }
}

function isReserved(relative: string): boolean {
  const parts = relative.toLowerCase().split(path.sep);
  return (
    parts.some(
      (part) => part === ".state" || part === ".git" || part === "node_modules",
    ) ||
    (parts.includes(".arm") && parts.at(-1) === "config.json")
  );
}

function workspacePath(root: string, target: string): string {
  const candidate = ensureContained(root, path.resolve(root, target));
  if (isReserved(path.relative(root, candidate)))
    throw new RangeError("Path is reserved for runtime state or configuration");
  return candidate;
}

async function readImage(
  filename: string,
  mediaType: string,
  limit: number,
): Promise<ReadFileResult> {
  const file = await open(filename, "r");
  try {
    const { size } = await file.stat();
    if (size > limit) throw new RangeError("Image exceeds maxImageBytes");
    const data = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw new Error("Image changed while reading");
    return { type: "image", data: data.subarray(0, size), mediaType };
  } finally {
    await file.close();
  }
}

export function createMemorizerTools(options: {
  workspaceRoot: string;
  transaction: StagedMemoryTransaction;
  maxImageBytes: number;
  readers?: readonly NativeTrajectoryReader[];
}) {
  const root = path.resolve(options.workspaceRoot);
  const activeFilename = options.transaction.vault.activeFilename;
  const readers = new Map(
    options.readers?.map((reader) => [reader.sourceId, reader]),
  );
  let canonicalMemory:
    | Promise<{ filename: string; directory: string }>
    | undefined;
  function memoryPaths() {
    canonicalMemory ??= realpath(path.dirname(activeFilename))
      .then(async (directory) => {
        const filename = await realpath(activeFilename).catch(
          (cause: unknown) => {
            if (!hasErrorCode(cause, "ENOENT")) throw cause;
            return path.join(directory, path.basename(activeFilename));
          },
        );
        return { filename, directory };
      })
      .catch((cause: unknown) => {
        canonicalMemory = undefined;
        throw cause;
      });
    return canonicalMemory;
  }
  async function resolveWorkspace(
    target: string,
    canonicalRoot: string,
  ): Promise<string> {
    const filename = workspacePath(
      root,
      target === "memories.md" ? activeFilename : target,
    );
    const resolved = await realpath(filename).catch(async (cause: unknown) => {
      if (!hasErrorCode(cause, "ENOENT")) throw cause;
      if (normalizedPath(filename) === normalizedPath(activeFilename))
        return (await memoryPaths()).filename;
      if (
        path.basename(filename) !== options.transaction.createdArchive?.filename
      )
        throw cause;
      const parent = await realpath(path.dirname(filename));
      if (
        normalizedPath(parent) !==
        normalizedPath((await memoryPaths()).directory)
      )
        throw cause;
      return path.join(parent, path.basename(filename));
    });
    return workspacePath(canonicalRoot, resolved);
  }
  async function stagedText(filename: string): Promise<string | undefined> {
    const canonicalFilename = normalizedPath(filename);
    const { filename: active, directory } = await memoryPaths();
    if (normalizedPath(active) === canonicalFilename)
      return options.transaction.activeContent;
    const archive = options.transaction.createdArchive;
    if (
      archive &&
      normalizedPath(path.join(directory, archive.filename)) ===
        canonicalFilename
    )
      return archive.content;
    return undefined;
  }
  async function list(pattern: string, canonicalRoot: string, cwd = ".") {
    const directory = await resolveWorkspace(cwd, canonicalRoot);
    const files = await glob(pattern.replaceAll("\\", "/"), {
      cwd: directory,
      absolute: true,
      onlyFiles: true,
      followSymbolicLinks: false,
      dot: true,
      ignore: [
        ...workspaceGlobIgnore,
        "**/.state/**",
        "**/.arm/**/config.json",
      ],
    });
    const allowed = files
      .sort()
      .filter(
        (file) =>
          isContained(canonicalRoot, file) &&
          !isReserved(path.relative(canonicalRoot, file)),
      );
    const resolved = await Promise.all(
      allowed.map((file) =>
        realpath(file).catch((cause: unknown) => {
          if (!hasErrorCode(cause, "ENOENT")) throw cause;
        }),
      ),
    );
    return resolved.filter(
      (file): file is string =>
        typeof file === "string" &&
        isContained(canonicalRoot, file) &&
        !isReserved(path.relative(canonicalRoot, file)),
    );
  }
  return {
    async read_file(raw: ReadFileInput): Promise<ReadFileResult> {
      const input = ReadFileSchema.parse(raw);
      const reader =
        input.path === "memories.md" ? undefined : readers.get(input.path);
      if (reader?.readTextRange) {
        const text = await reader.readTextRange(
          input.startLine ?? 1,
          input.endLine ?? Number.MAX_SAFE_INTEGER,
          maxTextBytes,
        );
        return { type: "text", text };
      }
      const trajectory = reader?.filename;
      const filename =
        trajectory !== undefined
          ? path.resolve(root, trajectory)
          : await resolveWorkspace(input.path, await realpath(root));
      let content =
        trajectory === undefined ? await stagedText(filename) : undefined;
      if (content === undefined) {
        const mediaType = imageTypes.get(path.extname(filename).toLowerCase());
        if (mediaType)
          return readImage(filename, mediaType, options.maxImageBytes);
        content = await boundedText(filename);
      }
      if (content === undefined || Buffer.byteLength(content) > maxTextBytes)
        throw new RangeError("Text input is binary or exceeds 2 MiB");
      const lines = content.split(/\r?\n/u);
      if (lines.at(-1) === "") lines.pop();
      const start = input.startLine ?? 1;
      return {
        type: "text",
        text: lines
          .slice(start - 1, input.endLine)
          .map((text, index) => [start + index, text].join(": "))
          .join("\n"),
      };
    },
    async grep(raw: GrepInput) {
      const input = GrepSchema.parse(raw);
      const canonicalRoot = await realpath(root);
      const pattern = new RegExp(input.pattern, "u");
      const targets = new Map<
        string,
        { filename?: string; reader?: NativeTrajectoryReader }
      >();
      const addReader = (name: string, reader: NativeTrajectoryReader) => {
        const filename =
          reader.filename === undefined
            ? undefined
            : path.resolve(root, reader.filename);
        if (filename !== undefined || reader.readTextRange)
          targets.set(name, {
            reader,
            ...(filename !== undefined && { filename }),
          });
      };
      const trajectory =
        input.path === undefined || input.path === "memories.md"
          ? undefined
          : readers.get(input.path);
      if (
        input.path &&
        (trajectory?.filename !== undefined || trajectory?.readTextRange)
      ) {
        addReader(input.path, trajectory);
      } else {
        const requested =
          input.path === undefined
            ? undefined
            : await resolveWorkspace(input.path, canonicalRoot);
        const files =
          requested &&
          ((await stagedText(requested)) !== undefined ||
            (await stat(requested)).isFile())
            ? [requested]
            : await list(input.glob ?? "**/*", canonicalRoot, input.path);
        for (const filename of files)
          targets.set(
            path.relative(canonicalRoot, filename).replaceAll("\\", "/"),
            { filename },
          );
        if (!input.path && !input.glob)
          for (const [source, reader] of readers) addReader(source, reader);
      }
      const results: { path: string; line: number; text: string }[] = [];
      const limit = input.maxResults ?? 100;
      for (const [name, { filename, reader }] of targets) {
        if (reader?.readTextRange) {
          const latest = await reader.getLatestUnit();
          const nextUnit = (after: number) =>
            reader.nextUnit ? reader.nextUnit(after) : after + 1;
          let batchSize = 256;
          for (
            let start = await nextUnit(0);
            start !== null && start <= latest;
          ) {
            const end = Math.min(start + batchSize - 1, latest);
            let content: string;
            try {
              content = await reader.readTextRange(start, end, maxTextBytes);
            } catch (cause) {
              if (!(cause instanceof TrajectoryTextLimitError)) throw cause;
              if (end === start) start = await nextUnit(end);
              else batchSize = Math.max(1, Math.floor((end - start + 1) / 2));
              continue;
            }
            if (batchSize < 256) batchSize = Math.min(256, batchSize * 2);
            for (const row of content ? content.split("\n") : []) {
              const separator = row.indexOf(": ");
              const line = Number(row.slice(0, separator));
              if (separator < 1 || !Number.isSafeInteger(line) || line < 1)
                throw new Error(
                  "Trajectory reader returned an invalid numbered line",
                );
              const text = row.slice(separator + 2);
              if (pattern.test(text)) results.push({ path: name, line, text });
              if (results.length >= limit) return results;
            }
            start = await nextUnit(end);
          }
          continue;
        }
        if (
          filename === undefined ||
          imageTypes.has(path.extname(filename).toLowerCase())
        )
          continue;
        const content =
          (reader ? undefined : await stagedText(filename)) ??
          (await boundedText(filename));
        if (content === undefined || Buffer.byteLength(content) > maxTextBytes)
          continue;
        for (const [index, text] of content.split(/\r?\n/u).entries()) {
          if (pattern.test(text))
            results.push({ path: name, line: index + 1, text });
          if (results.length >= limit) return results;
        }
      }
      return results;
    },
    async glob(raw: GlobInput) {
      const input = GlobSchema.parse(raw);
      const canonicalRoot = await realpath(root);
      return (await list(input.pattern, canonicalRoot, input.cwd)).map((file) =>
        path.relative(canonicalRoot, file).replaceAll("\\", "/"),
      );
    },
    apply_patch(raw: StagedMemoryOperation) {
      const snapshot = options.transaction.applyPatch(raw);
      return {
        applied: true,
        ...(snapshot.createdArchive && {
          archive: snapshot.createdArchive.filename,
        }),
      };
    },
  };
}

export type MemorizerTools = ReturnType<typeof createMemorizerTools>;
