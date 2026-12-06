import { Buffer } from "node:buffer";
import { open } from "node:fs/promises";
import { TextDecoder } from "node:util";
import { z } from "zod";
import {
  type NormalizedTrajectoryEntry,
  NormalizedTrajectoryEntrySchema,
  type TrajectoryRef,
  TrajectoryRefSchema,
} from "@/types/domain";
import type { NativeTrajectoryReader } from "./native-reader";

export type JsonlLineNormalizer = (
  record: unknown,
  unit: number,
) => Omit<NormalizedTrajectoryEntry, "unit"> | null | undefined;

const cursorValue = z.int().nonnegative();
const positiveInteger = z.int().positive();
const decoder = new TextDecoder("utf-8", { fatal: true });

export class TrajectoryTextLimitError extends RangeError {}

export function normalizeJsonlRecord(
  text: string,
  unit: number,
  normalize: JsonlLineNormalizer,
): NormalizedTrajectoryEntry | undefined {
  const trimmed = text.replace(/\r$/u, "");
  if (!trimmed.trim()) return undefined;
  const normalized = normalize(JSON.parse(trimmed), unit);
  if (!normalized) return undefined;
  return NormalizedTrajectoryEntrySchema.parse({
    ...normalized,
    unit,
  });
}

export function validateTrajectoryUnitRef(
  sourceId: string,
  latestUnit: number,
  ref: TrajectoryRef,
) {
  if (!TrajectoryRefSchema.safeParse(ref).success || ref.source !== sourceId) {
    return {
      valid: false as const,
      reason: "Trajectory source or unit range is invalid",
    };
  }
  const valid = (ref.endUnit ?? ref.startUnit) <= latestUnit;
  return valid
    ? { valid: true as const }
    : {
        valid: false as const,
        reason: "Reference exceeds the complete trajectory line range",
      };
}

export class JsonlTrajectoryReader implements NativeTrajectoryReader {
  private checkpoint = { unit: 0, offset: 0 };
  private textCheckpoint = { unit: 0, offset: 0 };

  constructor(
    readonly sourceId: string,
    readonly filename: string,
    private readonly normalize: JsonlLineNormalizer,
  ) {
    z.string().min(1).parse(sourceId);
    z.string().min(1).parse(filename);
  }

  async readSince(afterUnit: number, byteOffset?: number) {
    cursorValue.parse(afterUnit);
    const start =
      byteOffset === undefined
        ? { unit: 0, offset: 0 }
        : { unit: afterUnit, offset: cursorValue.parse(byteOffset) };
    const entries: NormalizedTrajectoryEntry[] = [];
    const end = await this.scan(start, (line, unit) => {
      if (unit <= afterUnit) return true;
      const entry = normalizeJsonlRecord(
        decoder.decode(line),
        unit,
        this.normalize,
      );
      if (entry) entries.push(entry);
      return true;
    });
    if (end.unit < afterUnit)
      throw new RangeError("Trajectory cursor exceeds complete rows");
    return { entries, latestUnit: end.unit, nextByteOffset: end.offset };
  }

  async getLatestUnit(): Promise<number> {
    return (await this.scan(this.checkpoint)).unit;
  }

  async validateRef(ref: TrajectoryRef) {
    return validateTrajectoryUnitRef(
      this.sourceId,
      await this.getLatestUnit(),
      ref,
    );
  }

  async readTextRange(
    startUnit: number,
    endUnit: number,
    maxBytes = 2 * 1024 * 1024,
  ): Promise<string> {
    positiveInteger.parse(startUnit);
    positiveInteger.parse(endUnit);
    positiveInteger.parse(maxBytes);
    if (endUnit < startUnit)
      throw new RangeError("Invalid trajectory text range");

    const lines: string[] = [];
    let bytes = 0;
    const start =
      this.textCheckpoint.unit < startUnit
        ? this.textCheckpoint
        : { unit: 0, offset: 0 };
    this.textCheckpoint = await this.scan(
      start,
      (line, unit) => {
        const text = `${unit}: ${decoder.decode(line).replace(/\r$/u, "")}`;
        bytes += Buffer.byteLength(text) + (lines.length > 0 ? 1 : 0);
        if (bytes > maxBytes)
          throw new TrajectoryTextLimitError(
            "Trajectory text exceeds byte limit",
          );
        lines.push(text);
        return unit < endUnit;
      },
      startUnit,
      maxBytes,
    );
    return lines.join("\n");
  }

  private async scan(
    start: { unit: number; offset: number },
    onLine?: (line: Buffer, unit: number) => boolean,
    firstUnit = 1,
    maxLineBytes = Infinity,
  ) {
    const file = await open(this.filename, "r");
    try {
      const { size } = await file.stat();
      if (this.checkpoint.offset > size) {
        const checkpointWasStart = start === this.checkpoint;
        this.checkpoint = { unit: 0, offset: 0 };
        if (checkpointWasStart) start = this.checkpoint;
      }
      if (this.textCheckpoint.offset > size) {
        if (start === this.textCheckpoint) start = { unit: 0, offset: 0 };
        this.textCheckpoint = { unit: 0, offset: 0 };
      }
      const buffer = Buffer.allocUnsafe(64 * 1024);
      if (
        start.offset > size ||
        (start.offset === 0) !== (start.unit === 0) ||
        start.unit > start.offset
      ) {
        throw new RangeError("Trajectory byte cursor is outside the file");
      }
      if (start.offset > 0) {
        const boundary = await file.read(buffer, 0, 1, start.offset - 1);
        if (boundary.bytesRead !== 1 || buffer[0] !== 10)
          throw new RangeError(
            "Trajectory byte cursor must end after a complete line",
          );
      }
      let position = start.offset;
      let offset = start.offset;
      let unit = start.unit;
      const trackText = maxLineBytes !== Infinity;
      if (trackText && unit === firstUnit - 1) this.textCheckpoint = start;
      const fragments: Buffer[] = [];
      let fragmentBytes = 0;
      while (position < size) {
        const { bytesRead } = await file.read(
          buffer,
          0,
          Math.min(buffer.length, size - position),
          position,
        );
        if (bytesRead === 0)
          throw new Error("Trajectory file was truncated while reading");
        const chunk = buffer.subarray(0, bytesRead);
        let lineStart = 0;
        for (
          let newline = chunk.indexOf(10);
          newline !== -1;
          newline = chunk.indexOf(10, lineStart)
        ) {
          unit += 1;
          offset = position + newline + 1;
          // 读取超限后重试或跳过时，从目标范围之前的边界继续。
          if (trackText && unit === firstUnit - 1)
            this.textCheckpoint = { unit, offset };
          if (onLine && unit >= firstUnit) {
            const line = chunk.subarray(lineStart, newline);
            if (fragmentBytes + line.length > maxLineBytes)
              throw new TrajectoryTextLimitError(
                "Trajectory text exceeds byte limit",
              );
            const more = onLine(
              fragments.length === 0
                ? line
                : Buffer.concat([...fragments, line]),
              unit,
            );
            if (more === false) return { unit, offset };
            fragments.length = 0;
            fragmentBytes = 0;
          }
          lineStart = newline + 1;
        }
        if (onLine && unit >= firstUnit - 1 && lineStart < bytesRead) {
          fragmentBytes += bytesRead - lineStart;
          if (fragmentBytes <= maxLineBytes)
            fragments.push(Buffer.from(chunk.subarray(lineStart)));
        }
        position += bytesRead;
      }
      // 未换行的尾部保持在游标之外，供宿主追加完整行后继续读取。
      if (!onLine && offset > this.checkpoint.offset)
        this.checkpoint = { unit, offset };
      return { unit, offset };
    } finally {
      await file.close();
    }
  }
}
