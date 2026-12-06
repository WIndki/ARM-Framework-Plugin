import { Buffer } from "node:buffer";
import { appendFile, mkdir, open, rm, stat, truncate } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  type SemanticChangelogEntry,
  SemanticChangelogEntrySchema,
} from "@/contracts";
import { hasErrorCode, readOptionalText } from "@/fs/fs-utils";

const versionSchema = z.int().nonnegative();
const chunkBytes = 16 * 1024;

export class SemanticChangelog {
  private readonly filename: string;

  constructor(private readonly directory: string) {
    this.filename = path.join(directory, "semantic-changelog.jsonl");
  }

  async append(
    entry: SemanticChangelogEntry,
    onFailure?: (rollback: () => Promise<void>) => void,
  ): Promise<void> {
    const valid = SemanticChangelogEntrySchema.parse(entry);
    await mkdir(this.directory, { recursive: true });
    if (onFailure) {
      const previous = await stat(this.filename).catch((cause: unknown) => {
        if (!hasErrorCode(cause, "ENOENT")) throw cause;
      });
      if (previous && !previous.isFile())
        throw new Error("Semantic changelog must be a regular file");
      onFailure(() =>
        previous === undefined
          ? rm(this.filename, { force: true })
          : truncate(this.filename, previous.size),
      );
    }
    await appendFile(this.filename, `${JSON.stringify(valid)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  async read(): Promise<SemanticChangelogEntry[]> {
    const text = await readOptionalText(this.filename);
    return (text ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => SemanticChangelogEntrySchema.parse(JSON.parse(line)));
  }

  async readRange(
    afterVersion: number,
    upToVersion: number,
  ): Promise<SemanticChangelogEntry[]> {
    versionSchema.parse(afterVersion);
    versionSchema.parse(upToVersion);
    if (afterVersion > upToVersion)
      throw new RangeError("Invalid semantic changelog version range");
    if (afterVersion === upToVersion) return [];
    const file = await open(this.filename, "r").catch((cause: unknown) => {
      if (!hasErrorCode(cause, "ENOENT")) throw cause;
    });
    if (!file) return [];
    try {
      const entries: SemanticChangelogEntry[] = [];
      const fragments: Buffer[] = [];
      const consumeLine = (prefix: Buffer) => {
        if (!prefix.length && !fragments.length) return false;
        // 整行拼接后再解码，避免多字节字符跨越读取边界。
        const line = fragments.length
          ? Buffer.concat([prefix, ...fragments.reverse()])
          : prefix;
        fragments.length = 0;
        const entry = SemanticChangelogEntrySchema.parse(
          JSON.parse(line.toString("utf8")),
        );
        if (entry.version <= afterVersion) return true;
        if (entry.version <= upToVersion) entries.push(entry);
        return false;
      };
      let { size: position } = await file.stat();
      while (position > 0) {
        const length = Math.min(chunkBytes, position);
        position -= length;
        const chunk = Buffer.allocUnsafe(length);
        let offset = 0;
        while (offset < length) {
          const { bytesRead } = await file.read(
            chunk,
            offset,
            length - offset,
            position + offset,
          );
          if (!bytesRead)
            throw new Error("Semantic changelog was truncated while reading");
          offset += bytesRead;
        }
        let end = length;
        while (end > 0) {
          const newline = chunk.lastIndexOf(10, end - 1);
          if (newline === -1) break;
          if (consumeLine(chunk.subarray(newline + 1, end)))
            return entries.reverse();
          end = newline;
        }
        if (position === 0) consumeLine(chunk.subarray(0, end));
        else if (end > 0) fragments.push(chunk.subarray(0, end));
      }
      return entries.reverse();
    } finally {
      await file.close();
    }
  }
}
