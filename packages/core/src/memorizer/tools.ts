import { Buffer } from "node:buffer";
import { open, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { glob } from "tinyglobby";
import { z } from "zod";
import {
  ensureContained,
  hasErrorCode,
  isContained,
  normalizedPath,
} from "@/fs/fs-utils";
import {
  StagedMemoryOperationSchema,
  type StagedMemoryTransaction,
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
  trajectoryFiles?: ReadonlyMap<string, string>;
}) {
  const root = path.resolve(options.workspaceRoot);
  const activeFilename = options.transaction.vault.activeFilename;
  async function resolveWorkspace(
    target: string,
    canonicalRoot: string,
  ): Promise<string> {
    const filename = workspacePath(root, target);
    const resolved = await realpath(filename).catch(async (cause: unknown) => {
      if (
        !hasErrorCode(cause, "ENOENT") ||
        path.basename(filename) !==
          options.transaction.snapshot.createdArchive?.filename
      )
        throw cause;
      const parent = await realpath(path.dirname(filename));
      if (
        normalizedPath(parent) !==
        normalizedPath(await realpath(path.dirname(activeFilename)))
      )
        throw cause;
      return path.join(parent, path.basename(filename));
    });
    return workspacePath(canonicalRoot, resolved);
  }
  async function stagedText(filename: string): Promise<string | undefined> {
    const canonicalFilename = normalizedPath(filename);
    if (normalizedPath(await realpath(activeFilename)) === canonicalFilename)
      return options.transaction.activeContent;
    const archive = options.transaction.snapshot.createdArchive;
    if (
      archive &&
      normalizedPath(
        path.join(
          await realpath(path.dirname(activeFilename)),
          archive.filename,
        ),
      ) === canonicalFilename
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
        "**/.git/**",
        "**/node_modules/**",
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
    const resolved = await Promise.all(allowed.map((file) => realpath(file)));
    return resolved.filter(
      (file) =>
        isContained(canonicalRoot, file) &&
        !isReserved(path.relative(canonicalRoot, file)),
    );
  }
  return {
    async read_file(raw: ReadFileInput): Promise<ReadFileResult> {
      const input = ReadFileSchema.parse(raw);
      const trajectory = options.trajectoryFiles?.get(input.path);
      const filename =
        trajectory ??
        (await resolveWorkspace(input.path, await realpath(root)));
      let content =
        trajectory === undefined ? await stagedText(filename) : undefined;
      if (content === undefined) {
        const mediaType = imageTypes.get(path.extname(filename).toLowerCase());
        if (mediaType)
          return readImage(filename, mediaType, options.maxImageBytes);
        content = await readFile(filename, "utf8");
      }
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
      const targets = new Map<string, string>();
      const trajectory =
        input.path === undefined
          ? undefined
          : options.trajectoryFiles?.get(input.path);
      if (input.path && trajectory !== undefined) {
        targets.set(input.path, trajectory);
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
            filename,
          );
        if (!input.path && !input.glob)
          for (const [source, filename] of options.trajectoryFiles ?? [])
            targets.set(source, filename);
      }
      const results: { path: string; line: number; text: string }[] = [];
      for (const [name, filename] of targets) {
        if (imageTypes.has(path.extname(filename).toLowerCase())) continue;
        const content =
          (options.trajectoryFiles?.has(name)
            ? undefined
            : await stagedText(filename)) ?? (await readFile(filename, "utf8"));
        if (content.includes("\0")) continue;
        for (const [index, text] of content.split(/\r?\n/u).entries()) {
          if (pattern.test(text))
            results.push({ path: name, line: index + 1, text });
          if (results.length >= (input.maxResults ?? 100)) return results;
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
    async apply_patch(raw: z.infer<typeof StagedMemoryOperationSchema>) {
      const snapshot = await options.transaction.applyPatch(
        StagedMemoryOperationSchema.parse(raw),
      );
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
