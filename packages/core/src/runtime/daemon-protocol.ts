import { z } from "zod";
import { WorkspaceSchedulerStateSchema } from "@/types/domain";
import { RuntimeDiagnosticsSchema, TelemetryRecordSchema } from "./telemetry";

const name = z.string().trim().min(1);
const session = z.string().regex(/^[A-Za-z0-9_-]+$/u);
export const DaemonInfoSchema = z.strictObject({
  pid: z.int().positive(),
  port: z.int().min(1).max(65535),
  token: z.string().regex(/^[0-9a-f]{64}$/u),
  startedAt: z.iso.datetime(),
  protocolVersion: z.literal(1),
});
export const WorkspaceRequestSchema = z.strictObject({
  workspaceRoot: name,
  sessionId: session.optional(),
});
export const PullDeltaRequestSchema = WorkspaceRequestSchema.extend({
  host: name.regex(/^[^:]+$/u),
  sessionId: session,
});
export const NotifyTrajectoryRequestSchema = WorkspaceRequestSchema.extend({
  sourceId: name,
  filename: name,
  host: name.regex(/^[^:]+$/u).optional(),
  readerOptions: z.record(z.string(), z.string()).optional(),
});
export const DrainRequestSchema = WorkspaceRequestSchema.extend({
  timeoutMs: z.int().positive().max(2_147_483_647).optional(),
});
export const HealthResponseSchema = z.strictObject({
  pid: z.int().positive(),
  protocolVersion: z.literal(1),
});
export const DeltaResponseSchema = z.strictObject({
  delta: z.string().nullable(),
});
export const AckResponseSchema = z.strictObject({ ok: z.literal(true) });
export const TelemetryResponseSchema = z.strictObject({
  records: z.array(TelemetryRecordSchema),
});
export const RuntimeStatusSchema = WorkspaceSchedulerStateSchema.safeExtend({
  enabled: z.boolean(),
  busy: z.boolean(),
  diagnostics: RuntimeDiagnosticsSchema,
});
export type RuntimeStatus = z.infer<typeof RuntimeStatusSchema>;
export type DaemonInfo = z.infer<typeof DaemonInfoSchema>;
export type WorkspaceRequest = z.infer<typeof WorkspaceRequestSchema>;
export type PullDeltaRequest = z.infer<typeof PullDeltaRequestSchema>;
export type NotifyTrajectoryRequest = z.infer<
  typeof NotifyTrajectoryRequestSchema
>;
export type DrainRequest = z.infer<typeof DrainRequestSchema>;
