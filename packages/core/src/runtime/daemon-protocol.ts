import path from "node:path";
import { z } from "zod";
import { readOptionalText } from "@/fs/fs-utils";
import { SessionIdSchema, WorkspaceRequestSchema } from "@/types/request";
import { TelemetryRecordSchema } from "./telemetry-schema";

const name = z.string().trim().min(1);
export const DaemonInfoSchema = z.strictObject({
  pid: z.int().positive(),
  port: z.int().min(1).max(65535),
  token: z.string().regex(/^[0-9a-f]{64}$/u),
  startedAt: z.iso.datetime(),
  protocolVersion: z.literal(1),
});
export const PullDeltaRequestSchema = WorkspaceRequestSchema.extend({
  host: name.regex(/^[^:]+$/u),
  sessionId: SessionIdSchema,
});
export const NotifyTrajectoryRequestSchema = WorkspaceRequestSchema.extend({
  sourceId: name,
  filename: name,
  host: name.regex(/^[^:]+$/u).optional(),
  readerOptions: z.record(z.string(), z.string()).optional(),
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
export { type RuntimeStatus, RuntimeStatusSchema } from "@/contracts";
export {
  type DrainRequest,
  DrainRequestSchema,
  type WorkspaceRequest,
  WorkspaceRequestSchema,
} from "@/types/request";
export type DaemonInfo = z.infer<typeof DaemonInfoSchema>;
export type PullDeltaRequest = z.infer<typeof PullDeltaRequestSchema>;
export type NotifyTrajectoryRequest = z.infer<
  typeof NotifyTrajectoryRequestSchema
>;

export async function readDaemonInfo(
  stateRoot: string,
  allowIncomplete = false,
): Promise<DaemonInfo | undefined> {
  const raw = await readOptionalText(path.join(stateRoot, "daemon.json"));
  if (raw === undefined) return undefined;
  try {
    return DaemonInfoSchema.parse(JSON.parse(raw));
  } catch (cause) {
    if (
      allowIncomplete &&
      (cause instanceof SyntaxError || cause instanceof z.ZodError)
    )
      return undefined;
    throw cause;
  }
}

export function daemonUrl(info: DaemonInfo, route: string): string {
  return `http://127.0.0.1:${info.port}${route}`;
}

export function daemonHeaders(info: DaemonInfo) {
  return {
    authorization: `Bearer ${info.token}`,
    "content-type": "application/json",
  };
}
