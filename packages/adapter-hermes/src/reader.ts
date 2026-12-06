import { Buffer } from "node:buffer";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  NativeTrajectoryReader,
  NormalizedTrajectoryEntry,
  TrajectoryRef,
} from "@windki/arm-core";
import {
  asRecord,
  normalizeMessageBlocks,
  SessionIdSchema,
  TrajectoryRefSchema,
  TrajectoryTextLimitError,
} from "@windki/arm-core";
import { z } from "zod";

export interface HermesTrajectoryReaderOptions {
  readonly dbPath?: string;
  readonly sessionId: string;
  readonly sourceId?: string;
}

const toolColumns = ["tool_calls", "tool_call_id", "tool_name"] as const;
// Node 22.15 读取 TEXT 时可能在 NUL 字节处截断。
const contentColumn =
  "CASE WHEN typeof(content) = 'text' THEN CAST(content AS BLOB) ELSE content END AS content_blob";

function decodeContent(value: unknown): unknown {
  const text =
    value instanceof Uint8Array ? Buffer.from(value).toString("utf8") : value;
  return typeof text === "string" && text.startsWith("\0json:")
    ? JSON.parse(text.slice("\0json:".length))
    : text;
}

function normalizeToolCalls(value: unknown) {
  const calls = typeof value === "string" && value ? JSON.parse(value) : value;
  if (!Array.isArray(calls)) return [];
  return normalizeMessageBlocks(
    calls.flatMap((item: unknown) => {
      const call = asRecord(item);
      if (!call) return [];
      return [
        {
          ...(asRecord(call.function) ?? call),
          type: "tool_call",
          id: call.id,
        },
      ];
    }),
  );
}

function rowPart(
  row: Record<string, unknown>,
): Omit<NormalizedTrajectoryEntry, "unit"> | null {
  const role = row.role;
  if (
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "system"
  )
    return null;
  const content = decodeContent(row.content_blob);
  if (role === "tool" && (row.tool_name || row.tool_call_id)) {
    return {
      role,
      parts: normalizeMessageBlocks([
        {
          type: "tool_result",
          name: row.tool_name,
          call_id: row.tool_call_id,
          output: content,
        },
      ]),
    };
  }
  const parts = normalizeMessageBlocks(
    content !== null && typeof content === "object" && !Array.isArray(content)
      ? [content]
      : content,
  );
  if (role === "assistant") parts.push(...normalizeToolCalls(row.tool_calls));
  return parts.length ? { role, parts } : null;
}

export class HermesSqliteTrajectoryReader implements NativeTrajectoryReader {
  readonly sourceId: string;
  readonly filename: string;
  private database: DatabaseSync | undefined;
  private messageColumns = "";
  constructor(private readonly options: HermesTrajectoryReaderOptions) {
    SessionIdSchema.parse(options.sessionId);
    this.sourceId = options.sourceId ?? `state.db#session:${options.sessionId}`;
    this.filename = path.resolve(
      options.dbPath ??
        path.join(
          process.env.HERMES_HOME ?? path.join(os.homedir(), ".hermes"),
          "state.db",
        ),
    );
    z.string().min(1).parse(this.sourceId);
  }
  private db(): DatabaseSync {
    if (this.database) return this.database;
    const database = new DatabaseSync(this.filename, { readOnly: true });
    try {
      database.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;");
      const columns = new Set(
        database
          .prepare("PRAGMA table_info(messages)")
          .all()
          .map((column) => column.name),
      );
      this.messageColumns = [
        "id",
        "role",
        contentColumn,
        ...toolColumns.filter((column) => columns.has(column)),
      ].join(", ");
    } catch (cause) {
      database.close();
      throw cause;
    }
    this.database = database;
    return database;
  }
  async readSince(afterUnit: number): Promise<{
    readonly entries: readonly NormalizedTrajectoryEntry[];
    readonly latestUnit: number;
  }> {
    z.int().nonnegative().parse(afterUnit);
    const database = this.db();
    const rows = database
      .prepare(
        `SELECT ${this.messageColumns} FROM messages WHERE session_id = ? AND id > ? ORDER BY id ASC`,
      )
      .all(this.options.sessionId, afterUnit) as Record<string, unknown>[];
    const entries: NormalizedTrajectoryEntry[] = [];
    for (const row of rows) {
      const part = rowPart(row);
      if (part) entries.push({ ...part, unit: Number(row.id) });
    }
    const latest =
      rows.length === 0 ? await this.getLatestUnit() : Number(rows.at(-1)?.id);
    if (afterUnit > latest)
      throw new RangeError(
        "Trajectory cursor exceeds the latest Hermes message",
      );
    return { entries, latestUnit: latest };
  }
  async getLatestUnit(): Promise<number> {
    const row = this.db()
      .prepare("SELECT MAX(id) AS id FROM messages WHERE session_id = ?")
      .get(this.options.sessionId) as { id?: number | bigint | null };
    return row.id === null || row.id === undefined ? 0 : Number(row.id);
  }

  async nextUnit(afterUnit: number): Promise<number | null> {
    z.int().nonnegative().parse(afterUnit);
    const row = this.db()
      .prepare(
        "SELECT MIN(id) AS id FROM messages WHERE session_id = ? AND id > ?",
      )
      .get(this.options.sessionId, afterUnit);
    return row?.id == null ? null : Number(row.id);
  }

  async readTextRange(
    startUnit: number,
    endUnit: number,
    maxBytes: number,
  ): Promise<string> {
    z.int().positive().parse(startUnit);
    z.int().positive().min(startUnit).parse(endUnit);
    z.int().positive().parse(maxBytes);
    const database = this.db();
    const rows = database
      .prepare(
        `SELECT ${this.messageColumns} FROM messages WHERE session_id = ? AND id BETWEEN ? AND ? ORDER BY id`,
      )
      .iterate(this.options.sessionId, startUnit, endUnit);
    const lines: string[] = [];
    let bytes = 0;
    for (const { id, role, content_blob, ...tools } of rows) {
      const line = `${id}: ${JSON.stringify({ role, content: decodeContent(content_blob), ...tools })}`;
      bytes += Buffer.byteLength(line) + (lines.length > 0 ? 1 : 0);
      if (bytes > maxBytes)
        throw new TrajectoryTextLimitError(
          "Trajectory text exceeds byte limit",
        );
      lines.push(line);
    }
    return lines.join("\n");
  }
  async validateRef(
    ref: TrajectoryRef,
  ): Promise<{ readonly valid: boolean; readonly reason?: string }> {
    if (
      !TrajectoryRefSchema.safeParse(ref).success ||
      ref.source !== this.sourceId
    )
      return {
        valid: false,
        reason: "Trajectory source or range does not match",
      };
    const end = ref.endUnit ?? ref.startUnit;
    const row = this.db()
      .prepare(
        "SELECT COUNT(DISTINCT id) AS count FROM messages WHERE session_id = ? AND id IN (?, ?)",
      )
      .get(this.options.sessionId, ref.startUnit, end);
    return row?.count === (end === ref.startUnit ? 1 : 2)
      ? { valid: true }
      : {
          valid: false,
          reason: "Hermes message reference is outside the session",
        };
  }
  close(): void {
    this.database?.close();
    this.database = undefined;
  }
}

export function createHermesTrajectoryReader(
  options: HermesTrajectoryReaderOptions,
): NativeTrajectoryReader {
  return new HermesSqliteTrajectoryReader(options);
}
