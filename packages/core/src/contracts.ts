import { z } from "zod";
import { RuntimeDiagnosticsSchema } from "@/runtime/telemetry-schema";
import {
  SemanticChangeSchema,
  WorkspaceSchedulerStateSchema,
} from "@/types/domain";

export {
  type ArmConfig,
  type ArmConfigOverrides,
  ArmConfigOverridesSchema,
  ArmConfigSchema,
  type ReasoningEffort,
  ReasoningEffortSchema,
} from "@/config/arm-config-schema";
export {
  type HostId,
  HostIdSchema,
  type HostScope,
  HostScopeSchema,
  type HostStatus,
  HostStatusSchema,
} from "@/hosts/host-registry-schema";
export {
  type RuntimeDiagnostics,
  RuntimeDiagnosticsSchema,
  type TelemetryRecord,
  TelemetryRecordSchema,
} from "@/runtime/telemetry-schema";
export {
  type SemanticChange,
  SemanticChangeSchema,
  type SemanticStatus,
  SemanticStatusSchema,
  type TokenUsage,
  TokenUsageSchema,
  type TrajectoryCursor,
  TrajectoryCursorSchema,
  type VerificationErrorCode,
  VerificationErrorCodeSchema,
  type VerificationResult,
  VerificationResultSchema,
} from "@/types/domain";
export {
  type DrainRequest,
  DrainRequestSchema,
  SessionIdSchema,
  TimeoutMsSchema,
  type WorkspaceRequest,
  WorkspaceRequestSchema,
} from "@/types/request";
export {
  type MemoryBlock,
  MemoryBlockSchema,
  type ParsedMemoryDocument,
  ParsedMemoryDocumentSchema,
  type ParsedTrajectoryRef,
  ParsedTrajectoryRefSchema,
  type ParsedWikilink,
  ParsedWikilinkSchema,
} from "@/vault/memory-document-schema";

export const SemanticChangelogEntrySchema = z.strictObject({
  version: z.int().positive(),
  changes: z.array(SemanticChangeSchema),
});
export type SemanticChangelogEntry = z.infer<
  typeof SemanticChangelogEntrySchema
>;

export const RuntimeStatusSchema = WorkspaceSchedulerStateSchema.safeExtend({
  enabled: z.boolean(),
  busy: z.boolean(),
  diagnostics: RuntimeDiagnosticsSchema,
});
export type RuntimeStatus = z.infer<typeof RuntimeStatusSchema>;
