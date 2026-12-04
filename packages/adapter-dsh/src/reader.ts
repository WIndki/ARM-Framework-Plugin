import { access, readdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify, TextDecoder } from "node:util";
import { zstdDecompress } from "node:zlib";
import {
  type ArmRuntime,
  hasErrorCode,
  isContained,
  type JsonlLineNormalizer,
  JsonlTrajectoryReader,
  type NativeTrajectoryReader,
  type NormalizedTrajectoryEntry,
  normalizeJsonlRecord,
  type TrajectoryRef,
  validateTrajectoryUnitRef,
} from "@windki/arm-core";
import { z } from "zod";
import { DshJsonlNormalizer } from "./normalizer";

const decompressZstd = promisify(zstdDecompress);
const cursorValue = z.int().nonnegative();
const safeSessionId = z
  .string()
  .regex(/^[A-Za-z0-9._-]+$/u)
  .refine((id) => id !== "." && id !== "..");
const decoder = new TextDecoder("utf-8", { fatal: true });

export class DshZstdTrajectoryReader implements NativeTrajectoryReader {
  constructor(
    readonly sourceId: string,
    readonly filename: string,
    private readonly normalize: JsonlLineNormalizer = DshJsonlNormalizer,
  ) {
    z.string().min(1).parse(sourceId);
    z.string().min(1).parse(filename);
  }

  private async readLines(): Promise<string[]> {
    const compressed = await readFile(this.filename);
    if (compressed.length === 0) return [];
    const text = decoder.decode(await decompressZstd(compressed));
    const lines = text.split("\n");
    // 按完整换行行计 unit，丢弃末尾尚未落盘的半行残片。
    lines.pop();
    return lines;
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
    const safeId = safeSessionId.parse(sessionId);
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
  readonly sourceId?: string;
  readonly filename?: string;
}

export interface DshRuntimeOptions extends DshTrajectoryReaderOptions {
  readonly runtime?: ArmRuntime;
  readonly dshHome?: string;
}

export function createDshTrajectoryReader(
  options: DshTrajectoryReaderOptions,
): NativeTrajectoryReader {
  if (options.sourceId === undefined || options.filename === undefined)
    throw new Error(
      "DSH sourceId and filename are required for trajectory reading",
    );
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
