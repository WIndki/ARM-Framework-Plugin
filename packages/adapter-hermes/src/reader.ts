import os from "node:os";
import path from "node:path";
import type {
  NativeTrajectoryReader,
  NormalizedTrajectoryEntry,
  TrajectoryRef,
} from "@windki/arm-core";
import { TrajectoryRefSchema } from "@windki/arm-core";
import { z } from "zod";

export interface HermesTrajectoryReaderOptions {
  readonly dbPath?: string;
  readonly sessionId: string;
  readonly sourceId?: string;
}

interface DatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): {
    all(...args: unknown[]): unknown[];
    get(...args: unknown[]): unknown;
  };
  close(): void;
}

function rowPart(row: Record<string, unknown>) {
  const role = row.role;
  if (
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "system"
  )
    return null;
  const content =
    typeof row.content === "string"
      ? row.content
      : JSON.stringify(row.content ?? "");
  return {
    role: role as "user" | "assistant" | "tool" | "system",
    parts: [{ type: "text" as const, text: content }],
  };
}

export class HermesSqliteTrajectoryReader implements NativeTrajectoryReader {
  readonly sourceId: string;
  private database: Promise<DatabaseLike> | undefined;
  constructor(private readonly options: HermesTrajectoryReaderOptions) {
    this.sourceId = options.sourceId ?? `state.db#session:${options.sessionId}`;
    z.string().min(1).parse(this.sourceId);
    z.string().min(1).parse(options.sessionId);
  }
  private db(): Promise<DatabaseLike> {
    this.database ??= (async () => {
      const sqlite = (await import("node:sqlite")) as unknown as {
        DatabaseSync: new (
          file: string,
          options: { readOnly: boolean },
        ) => DatabaseLike;
      };
      const database = new sqlite.DatabaseSync(
        this.options.dbPath ?? path.join(os.homedir(), ".hermes", "state.db"),
        { readOnly: true },
      );
      database.exec("PRAGMA query_only = ON; PRAGMA busy_timeout = 5000;");
      return database;
    })();
    return this.database;
  }
  async readSince(afterUnit: number): Promise<{
    readonly entries: readonly NormalizedTrajectoryEntry[];
    readonly latestUnit: number;
  }> {
    const rows = (await this.db())
      .prepare(
        "SELECT id, role, content FROM messages WHERE session_id = ? AND id > ? ORDER BY id ASC",
      )
      .all(this.options.sessionId, afterUnit) as Record<string, unknown>[];
    const entries: NormalizedTrajectoryEntry[] = [];
    for (const row of rows) {
      const part = rowPart(row);
      if (part) entries.push({ ...part, unit: Number(row.id) });
    }
    const latest =
      rows.length === 0 ? afterUnit : Number(rows.at(-1)?.id ?? afterUnit);
    return { entries, latestUnit: latest };
  }
  async getLatestUnit(): Promise<number> {
    const row = (await this.db())
      .prepare("SELECT MAX(id) AS id FROM messages WHERE session_id = ?")
      .get(this.options.sessionId) as { id?: number | bigint | null };
    return row.id === null || row.id === undefined ? 0 : Number(row.id);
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
    const id = ref.startUnit;
    const row = (await this.db())
      .prepare(
        "SELECT 1 AS found FROM messages WHERE session_id = ? AND id = ?",
      )
      .get(this.options.sessionId, id) as { found?: number } | undefined;
    const endRow =
      ref.endUnit === undefined || ref.endUnit === id
        ? row
        : ((await this.db())
            .prepare(
              "SELECT 1 AS found FROM messages WHERE session_id = ? AND id = ?",
            )
            .get(this.options.sessionId, ref.endUnit) as
            | { found?: number }
            | undefined);
    const latest = await this.getLatestUnit();
    return row?.found === 1 &&
      endRow?.found === 1 &&
      (ref.endUnit ?? ref.startUnit) <= latest
      ? { valid: true }
      : {
          valid: false,
          reason: "Hermes message reference is outside the session",
        };
  }
  close(): void {
    void this.database?.then((database) => database.close());
    this.database = undefined;
  }
}

export async function createHermesTrajectoryReader(
  options: HermesTrajectoryReaderOptions,
): Promise<NativeTrajectoryReader> {
  return new HermesSqliteTrajectoryReader(options);
}
