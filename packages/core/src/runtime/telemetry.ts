import { appendFile } from "node:fs/promises";
import path from "node:path";
import { readOptionalText, writeTextAtomic } from "@/fs/fs-utils";
import type { WorkspaceSchedulerState } from "@/types/domain";
import {
  type RuntimeDiagnostics,
  type TelemetryRecord,
  TelemetryRecordSchema,
} from "./telemetry-schema";
import { WriterLock } from "./writer-lock";

export { sanitizeErrorMessage } from "./error-sanitize";
// 统一汇总运行状态与遥测诊断，避免 ArmRuntime / ArmDaemon / WebUI 各自重复判定逻辑。
export function summarizeRuntimeDiagnostics(input: {
  enabled: boolean;
  busy: boolean;
  state: WorkspaceSchedulerState;
  records: readonly TelemetryRecord[];
  daemonRunning?: boolean;
}): RuntimeDiagnostics {
  let hookEventsSeen = 0;
  let lastNotify: TelemetryRecord | undefined;
  let lastPull: TelemetryRecord | undefined;
  let lastBatch: TelemetryRecord | undefined;
  for (const record of input.records) {
    if (record.event === "notify") {
      hookEventsSeen += 1;
      lastNotify = record;
    } else if (record.event === "pull") {
      hookEventsSeen += 1;
      lastPull = record;
    } else {
      lastBatch = record;
    }
  }
  const lastError =
    lastBatch &&
    (lastBatch.outcome === "failed" || lastBatch.outcome === "rejected")
      ? lastBatch.error
      : undefined;
  const hasPendingLag = Object.values(input.state.cursors).some(
    (cursor) => cursor.scheduledUnit > cursor.completedUnit,
  );
  let hint: string | undefined;
  if (!input.enabled) {
    hint = "ARM memory is disabled in config.";
  } else if (
    hookEventsSeen === 0 &&
    Object.keys(input.state.cursors).length === 0 &&
    input.state.committedVersion === 0
  ) {
    hint =
      "No host hook events received yet for this workspace. Verify host plugin/hook installation and trust approval (e.g. Codex /hooks or Settings -> Hooks).";
  } else if (input.busy) {
    hint = "Background memorizer batch is currently running.";
  } else if (
    lastBatch?.outcome === "failed" ||
    lastBatch?.outcome === "rejected"
  ) {
    hint =
      "Last background batch did not commit; inspect diagnostics.lastError or run arm verify.";
  } else if (hasPendingLag) {
    hint =
      "Pending trajectory units awaiting background consolidation; run arm drain to flush.";
  }
  return {
    ...(input.daemonRunning !== undefined && {
      daemonRunning: input.daemonRunning,
    }),
    hookEventsSeen,
    ...(lastNotify !== undefined && { lastNotifyAt: lastNotify.timestamp }),
    ...(lastPull !== undefined && { lastPullAt: lastPull.timestamp }),
    ...(lastBatch !== undefined && {
      lastBatchAt: lastBatch.timestamp,
      lastBatchOutcome: lastBatch.outcome,
      lastBatchLatencyMs: Math.round(lastBatch.backgroundBatchLatencyMs),
    }),
    ...(lastError !== undefined && { lastError }),
    ...(hint !== undefined && { hint }),
  };
}
const emptyTokenUsage = {
  input: 0,
  output: 0,
  cachedInput: 0,
  reasoning: 0,
};
const retainedLines = 2000;
const retentionCheckInterval = 128;

export class TelemetryCollector {
  private readonly filename: string;
  private readonly writer: WriterLock;
  private appendsUntilCheck = 1;
  constructor(
    directory: string,
    writer = new WriterLock(path.join(directory, "writer.lock")),
  ) {
    this.filename = path.join(directory, "telemetry.jsonl");
    this.writer = writer;
  }

  async append(
    event: TelemetryRecord["event"],
    fields: Partial<Omit<TelemetryRecord, "timestamp" | "event">> = {},
  ): Promise<void> {
    const record = TelemetryRecordSchema.parse({
      timestamp: new Date().toISOString(),
      event,
      lineLag: 0,
      committedVersionLag: 0,
      foregroundHookLatencyMs: 0,
      backgroundBatchLatencyMs: 0,
      verificationPassCount: 0,
      verificationRejectCount: 0,
      retryCount: 0,
      tokens: emptyTokenUsage,
      outcome: "ok",
      ...fields,
    });
    // 共用状态写锁，防止替换 JSONL 文件时遗失其他进程追加的记录。
    await this.writer.run(async () => {
      await appendFile(this.filename, `${JSON.stringify(record)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      if (--this.appendsUntilCheck <= 0) {
        const lines =
          (await readOptionalText(this.filename))
            ?.split("\n")
            .filter(Boolean) ?? [];
        if (lines.length > retainedLines)
          await writeTextAtomic(
            this.filename,
            `${lines.slice(-retainedLines).join("\n")}\n`,
          );
        this.appendsUntilCheck = retentionCheckInterval;
      }
    });
  }

  async read(): Promise<TelemetryRecord[]> {
    // 状态查询读取无需创建锁目录，避免未初始化工作区被静默写入 .arm/。
    const text = await readOptionalText(this.filename);
    return (text ?? "")
      .split("\n")
      .filter(Boolean)
      .slice(-retainedLines)
      .map((line) => TelemetryRecordSchema.parse(JSON.parse(line)));
  }
}
