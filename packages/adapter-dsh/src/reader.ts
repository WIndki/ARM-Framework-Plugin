import { Buffer } from "node:buffer";
import { once } from "node:events";
import { access, open, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify, TextDecoder } from "node:util";
import { createZstdDecompress, zstdDecompress } from "node:zlib";
import {
  type ArmRuntime,
  hasErrorCode,
  isContained,
  type JsonlLineNormalizer,
  JsonlTrajectoryReader,
  type NativeTrajectoryReader,
  type NormalizedTrajectoryEntry,
  normalizeJsonlRecord,
  SessionIdSchema,
  type TrajectoryRef,
  TrajectoryTextLimitError,
  validateTrajectoryUnitRef,
} from "@windki/arm-core";
import { z } from "zod";
import { DshJsonlNormalizer } from "./normalizer";

const decompressZstd = promisify(zstdDecompress);
const cursorValue = z.int().nonnegative();
const decoder = new TextDecoder("utf-8", { fatal: true });

function isTruncatedFrame(cause: unknown): boolean {
  return (
    hasErrorCode(cause, "Z_BUF_ERROR") ||
    (cause instanceof Error &&
      /unexpected (?:end of (?:file|input)|eof)/iu.test(cause.message))
  );
}

async function decompressPrefix(compressed: Buffer): Promise<Buffer> {
  const stream = createZstdDecompress();
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  const ended = once(stream, "end");
  stream.end(compressed);
  try {
    await ended;
  } catch (cause) {
    if (!isTruncatedFrame(cause) || chunks.length === 0) throw cause;
  }
  return Buffer.concat(chunks);
}

export class DshZstdTrajectoryReader implements NativeTrajectoryReader {
  private cache: { key: string; lines: Promise<string[]> } | undefined;
  private generation = 0;
  constructor(
    readonly sourceId: string,
    readonly filename: string,
    private readonly normalize: JsonlLineNormalizer = DshJsonlNormalizer,
  ) {
    z.string().min(1).parse(sourceId);
    z.string().min(1).parse(filename);
  }

  private async readLines(): Promise<string[]> {
    const generation = this.generation;
    const file = await open(this.filename, "r");
    try {
      const { ino, size, mtimeNs, ctimeNs } = await file.stat({ bigint: true });
      const key = [ino, size, mtimeNs, ctimeNs].join(":");
      if (this.cache?.key === key) return await this.cache.lines;
      const cache = {
        key,
        lines: file.readFile().then((data) => this.decompressLines(data)),
      };
      if (generation === this.generation) this.cache = cache;
      try {
        return await cache.lines;
      } catch (cause) {
        if (this.cache === cache) this.cache = undefined;
        throw cause;
      }
    } finally {
      await file.close();
    }
  }

  close(): void {
    this.generation++;
    this.cache = undefined;
  }

  private async decompressLines(compressed: Buffer): Promise<string[]> {
    if (compressed.length === 0) return [];
    const data = await decompressZstd(compressed).catch((cause: unknown) => {
      if (!isTruncatedFrame(cause)) throw cause;
      return decompressPrefix(compressed);
    });
    // 只解码完整行，避免末尾截断的 UTF-8 字符影响前面的记录。
    const lines = decoder
      .decode(data.subarray(0, data.lastIndexOf(0x0a) + 1))
      .split("\n");
    lines.pop();
    return lines.map((line) => line.replace(/\r$/u, ""));
  }

  async readSince(afterUnit: number) {
    cursorValue.parse(afterUnit);
    const lines = await this.readLines();
    if (afterUnit > lines.length)
      throw new RangeError("Trajectory cursor exceeds complete rows");
    const entries: NormalizedTrajectoryEntry[] = [];
    for (let index = afterUnit; index < lines.length; index++) {
      const entry = normalizeJsonlRecord(
        lines[index] ?? "",
        index + 1,
        this.normalize,
      );
      if (entry) entries.push(entry);
    }
    return { entries, latestUnit: lines.length };
  }

  async getLatestUnit(): Promise<number> {
    return (await this.readLines()).length;
  }

  async readTextRange(
    startUnit: number,
    endUnit: number,
    maxBytes: number,
  ): Promise<string> {
    z.int().positive().parse(startUnit);
    z.int().positive().min(startUnit).parse(endUnit);
    z.int().positive().parse(maxBytes);
    const lines = await this.readLines();
    const result: string[] = [];
    let bytes = 0;
    const last = Math.min(endUnit, lines.length);
    for (let unit = startUnit; unit <= last; unit++) {
      const line = `${unit}: ${lines[unit - 1]}`;
      bytes += Buffer.byteLength(line) + (result.length > 0 ? 1 : 0);
      if (bytes > maxBytes)
        throw new TrajectoryTextLimitError(
          "Trajectory text exceeds byte limit",
        );
      result.push(line);
    }
    return result.join("\n");
  }

  async validateRef(ref: TrajectoryRef) {
    return validateTrajectoryUnitRef(
      this.sourceId,
      await this.getLatestUnit(),
      ref,
    );
  }
}

export interface DshSessionResolverOptions {
  readonly dshHome?: string;
}

async function listDirectories(dir: string) {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return [];
    throw cause;
  }
}

export class DshSessionResolver {
  private readonly cache = new Map<string, string>();
  private readonly dshHome: string;

  constructor(options: DshSessionResolverOptions = {}) {
    this.dshHome = path.resolve(
      options.dshHome ??
        process.env.DSH_HOME ??
        path.join(os.homedir(), ".dsh"),
    );
  }

  async resolve(sessionId: string): Promise<string> {
    const safeId = SessionIdSchema.parse(sessionId);
    const cached = this.cache.get(safeId);
    if (cached) {
      try {
        await access(cached);
        return cached;
      } catch (cause) {
        if (!hasErrorCode(cause, "ENOENT")) throw cause;
        this.cache.delete(safeId);
      }
    }
    const sessionsDir = path.join(this.dshHome, "sessions");
    const workspaces = await listDirectories(sessionsDir);
    for (const workspace of workspaces) {
      if (!workspace.isDirectory()) continue;
      const workspaceDir = path.join(sessionsDir, workspace.name);
      const sessionDir = path.join(workspaceDir, safeId);
      if (!isContained(workspaceDir, sessionDir))
        throw new Error(`Unsafe DSH session path for ${safeId}`);
      const v4Zstd = path.join(sessionDir, "session.v4.jsonl.zstd");
      try {
        await access(v4Zstd);
        this.cache.set(safeId, v4Zstd);
        return v4Zstd;
      } catch (cause) {
        if (!hasErrorCode(cause, "ENOENT")) throw cause;
      }
      const files = await listDirectories(sessionDir);
      const plain = files
        .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
        .map((entry) => path.join(sessionDir, entry.name))
        .sort()
        .at(-1);
      if (plain) {
        this.cache.set(safeId, plain);
        return plain;
      }
    }
    const missing = new Error(
      `DSH session file was not found for session ${safeId}`,
    );
    Object.assign(missing, { code: "ENOENT" });
    throw missing;
  }
}

export interface DshTrajectoryReaderOptions {
  readonly sourceId: string;
  readonly filename: string;
}

export interface DshRuntimeOptions extends Partial<DshTrajectoryReaderOptions> {
  readonly runtime?: ArmRuntime;
  readonly dshHome?: string;
}

export function createDshTrajectoryReader(
  options: DshTrajectoryReaderOptions,
): NativeTrajectoryReader {
  const resolved = path.resolve(options.filename);
  if (resolved.endsWith(".zstd"))
    return new DshZstdTrajectoryReader(
      options.sourceId,
      resolved,
      DshJsonlNormalizer,
    );
  return new JsonlTrajectoryReader(
    options.sourceId,
    resolved,
    DshJsonlNormalizer,
  );
}
