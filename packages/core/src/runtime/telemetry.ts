import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readOptionalText } from "@/fs/fs-utils";
import { TokenUsageSchema } from "@/memorizer/memorizer-runner";
import type { WorkspaceSchedulerState } from "@/types/domain";
import { WriterLock } from "./writer-lock";

const count = z.int().nonnegative();
const duration = z.number().nonnegative();
export const TelemetryRecordSchema = z.strictObject({
  timestamp: z.iso.datetime(),
  event: z.enum(["notify", "pull", "batch"]),
  sourceId: z.string().min(1).optional(),
  lineLag: count,
  committedVersionLag: count,
  foregroundHookLatencyMs: duration,
  backgroundBatchLatencyMs: duration,
  verificationPassCount: count,
  verificationRejectCount: count,
  retryCount: count,
  tokens: TokenUsageSchema,
  outcome: z.enum(["ok", "rejected", "failed"]),
  error: z.string().min(1).max(1000).optional(),
});
export type TelemetryRecord = z.infer<typeof TelemetryRecordSchema>;

export const RuntimeDiagnosticsSchema = z.strictObject({
  daemonRunning: z.boolean().optional(),
  hookEventsSeen: count,
  lastNotifyAt: z.iso.datetime().optional(),
  lastPullAt: z.iso.datetime().optional(),
  lastBatchAt: z.iso.datetime().optional(),
  lastBatchOutcome: z.enum(["ok", "rejected", "failed"]).optional(),
  lastBatchLatencyMs: duration.optional(),
  lastError: z.string().min(1).max(1000).optional(),
  hint: z.string().min(1).optional(),
});
export type RuntimeDiagnostics = z.infer<typeof RuntimeDiagnosticsSchema>;

// 折叠换行并脱敏可能出现在异常信息中的鉴权凭据，仅保留排障所需的单行摘要。
export function sanitizeErrorMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const cleaned = raw
    .replace(/Bearer\s+\S+/giu, "Bearer ***")
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/gu, "sk-***")
    .replace(/\bnpm_[A-Za-z0-9]{6,}\b/gu, "npm_***")
    .replace(/\s+/gu, " ")
    .trim();
  return (cleaned || "Unknown error").slice(0, 500);
}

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

export class TelemetryCollector {
  private readonly filename: string;
  private readonly lock: WriterLock;
  constructor(private readonly directory: string) {
    this.filename = path.join(directory, "telemetry.jsonl");
    this.lock = new WriterLock(path.join(directory, "telemetry.lock"));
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
    await this.lock.run(async () => {
      await mkdir(this.directory, { recursive: true });
      await appendFile(this.filename, JSON.stringify(record) + "\n", {
        encoding: "utf8",
        mode: 0o600,
      });
    });
  }

  read(): Promise<TelemetryRecord[]> {
    return this.lock.run(() => this.readReadonly());
  }

  async readReadonly(): Promise<TelemetryRecord[]> {
    // 状态查询读取无需创建锁目录，避免未初始化工作区被静默写入 .arm/。
    const text = await readOptionalText(this.filename);
    return (text ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => TelemetryRecordSchema.parse(JSON.parse(line)));
  }
}
