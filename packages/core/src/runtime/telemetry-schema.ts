import { z } from "zod";
import { TokenUsageSchema } from "@/types/domain";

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
