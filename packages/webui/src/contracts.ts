import {
  ArmConfigOverridesSchema,
  HostStatusSchema,
  MemoryBlockSchema,
  ParsedMemoryDocumentSchema,
  ReasoningEffortSchema,
  RuntimeStatusSchema,
  SemanticChangelogEntrySchema,
  SemanticStatusSchema,
  SessionIdSchema,
  TelemetryRecordSchema,
  TimeoutMsSchema,
  VerificationResultSchema,
  WorkspaceRequestSchema,
} from "@windki/arm-core/contracts";
import { z } from "zod";

export type {
  ArmConfigOverrides,
  DrainRequest,
  MemoryBlock,
  ParsedTrajectoryRef,
  SemanticStatus,
  TelemetryRecord,
  TrajectoryCursor,
  WorkspaceRequest as RuntimeRequest,
} from "@windki/arm-core/contracts";
export { DrainRequestSchema } from "@windki/arm-core/contracts";

export const WorkspaceQuerySchema = z.strictObject({
  workspace: z.string().trim().min(1).optional(),
  session: SessionIdSchema.optional(),
});
export type WorkspaceScope = z.infer<typeof WorkspaceQuerySchema>;

export const RuntimeRequestSchema = WorkspaceRequestSchema;

const clearableOverrides = ArmConfigOverridesSchema.extend({
  apiKey: z.string().optional(),
  baseUrl: z.string().optional(),
});
export const ConfigUpdateSchema = z.strictObject({
  scope: z.enum(["global", "workspace"]),
  workspaceRoot: z.string().trim().min(1).optional(),
  overrides: clearableOverrides,
  clearKeys: z.array(ArmConfigOverridesSchema.keyof()).optional(),
  clearApiKey: z.boolean().optional(),
});
export type ConfigUpdate = z.infer<typeof ConfigUpdateSchema>;

export const ConnectionRequestSchema = ConfigUpdateSchema.partial({
  overrides: true,
  scope: true,
}).extend({
  timeoutMs: TimeoutMsSchema.max(60_000).optional(),
});
export type ConnectionRequest = z.infer<typeof ConnectionRequestSchema>;

export const ChangelogQuerySchema = WorkspaceQuerySchema.extend({
  limit: z
    .string()
    .optional()
    .transform(Number)
    .pipe(z.int().min(1).max(2_000))
    .default(200),
});
export const TelemetryQuerySchema = ChangelogQuerySchema.extend({
  event: TelemetryRecordSchema.shape.event.optional(),
});
export type TelemetryQuery = z.infer<typeof TelemetryQuerySchema>;
export const LocateBlockQuerySchema = WorkspaceQuerySchema.extend({
  id: z.string().regex(/^[es][1-9]\d*$/u),
});
export const ProvenanceQuerySchema = LocateBlockQuerySchema.extend({
  fileName: z.string().min(1),
});

const LocatedBlockSchema = z.strictObject({
  file: z.string(),
  block: MemoryBlockSchema,
});
export const ProvenanceResponseSchema = z.strictObject({
  incoming: z.array(LocatedBlockSchema),
  outgoing: z.array(LocatedBlockSchema),
});
export const LocateBlockResponseSchema = LocatedBlockSchema;
export type ProvenanceResponse = z.infer<typeof ProvenanceResponseSchema>;
export type LocatedBlock = z.infer<typeof LocatedBlockSchema>;
export const ArchiveResponseSchema = z.strictObject({
  fileName: z.string(),
  content: z.string(),
  document: ParsedMemoryDocumentSchema,
});
export type ArchiveResponse = z.infer<typeof ArchiveResponseSchema>;
export const MemoryResponseSchema = ArchiveResponseSchema.extend({
  archives: z.array(z.string()),
});
export type MemoryResponse = z.infer<typeof MemoryResponseSchema>;

const maskedOverridesSchema = ArmConfigOverridesSchema.omit({
  apiKey: true,
}).extend({
  hasApiKey: z.boolean(),
  apiKeyPreview: z.string().nullable(),
});
const maskedConfigSchema = maskedOverridesSchema.required().extend({
  baseUrl: maskedOverridesSchema.shape.baseUrl,
});
export const ConfigResponseSchema = z.strictObject({
  global: maskedOverridesSchema,
  workspace: maskedOverridesSchema,
  effective: maskedConfigSchema,
  hasApiKey: z.boolean(),
  defaultWorkspace: z.string(),
  workspaceRoot: z.string(),
});
export type ConfigResponse = z.infer<typeof ConfigResponseSchema>;
export const ConfigSaveResponseSchema = z.strictObject({
  ok: z.literal(true),
  config: maskedOverridesSchema,
});

export const ConnectionResponseSchema = z.strictObject({
  ok: z.boolean(),
  provider: z.string(),
  model: z.string(),
  latencyMs: z.number(),
  message: z.string(),
});
export type ConnectionTestResult = z.infer<typeof ConnectionResponseSchema>;
export const StatusResponseSchema = RuntimeStatusSchema;
export type StatusResponse = z.infer<typeof StatusResponseSchema>;
export const HostListResponseSchema = z.strictObject({
  hosts: z.array(HostStatusSchema),
});
export const ChangelogResponseSchema = z.array(SemanticChangelogEntrySchema);
export type ChangelogEntry = z.infer<typeof ChangelogResponseSchema>[number];
export const TelemetryResponseSchema = z.array(TelemetryRecordSchema);
export const VerifyResponseSchema = VerificationResultSchema;
export const DrainResponseSchema = z.strictObject({ ok: z.literal(true) });
export const AssetQuerySchema = WorkspaceQuerySchema.extend({
  path: z.string().trim().min(1),
});
export const semanticStatuses = SemanticStatusSchema.options;
export const Providers =
  ArmConfigOverridesSchema.shape.memorizerProvider.unwrap().options;
export const MemoryScopes =
  ArmConfigOverridesSchema.shape.memoryScope.unwrap().options;
export const Efforts = ReasoningEffortSchema.options;
export type HostStatus = z.infer<typeof HostStatusSchema>;
