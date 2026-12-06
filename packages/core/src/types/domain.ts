import { z } from "zod";

const unit = z.int().positive();
const version = z.int().nonnegative();
const nonempty = z.string().min(1);

type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

export const TokenUsageSchema = z.strictObject({
  input: version,
  output: version,
  cachedInput: version,
  reasoning: version,
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const SemanticStatusSchema = z.enum([
  "active",
  "superseded",
  "stale",
  "contradicted",
  "downgraded",
]);
export type SemanticStatus = z.infer<typeof SemanticStatusSchema>;

export const TrajectoryRefSchema = z
  .strictObject({
    source: nonempty,
    startUnit: unit,
    endUnit: unit.optional(),
  })
  .refine(
    ({ startUnit, endUnit }) => endUnit === undefined || startUnit <= endUnit,
  );
export type TrajectoryRef = z.infer<typeof TrajectoryRefSchema>;

export const MultimodalPartSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string() }),
  z.strictObject({
    type: z.literal("image_path"),
    path: nonempty,
    mimeType: nonempty.optional(),
  }),
  z.strictObject({
    type: z.literal("image_base64"),
    data: nonempty,
    mimeType: nonempty,
  }),
  z.strictObject({
    type: z.literal("tool_call"),
    name: nonempty,
    input: z.string(),
    callId: nonempty.optional(),
  }),
  z.strictObject({
    type: z.literal("tool_result"),
    name: nonempty,
    output: z.string(),
    callId: nonempty.optional(),
    isError: z.boolean().optional(),
  }),
]);
export type MultimodalPart = z.infer<typeof MultimodalPartSchema>;

export const NormalizedTrajectoryEntrySchema = z
  .strictObject({
    unit,
    role: z.enum(["user", "assistant", "tool", "system"]),
    timestamp: nonempty.optional(),
    parts: z.array(MultimodalPartSchema).readonly(),
  })
  .readonly();
export type NormalizedTrajectoryEntry = z.infer<
  typeof NormalizedTrajectoryEntrySchema
>;

export const TrajectoryCursorSchema = z
  .strictObject({
    completedUnit: version,
    scheduledUnit: version,
    byteOffset: version.optional(),
  })
  .refine((cursor) => cursor.completedUnit <= cursor.scheduledUnit);
export type TrajectoryCursor = z.infer<typeof TrajectoryCursorSchema>;

const HandoffSummarySchema = z.strictObject({
  text: z.string().max(1500),
  updatedAt: z.iso.datetime(),
  version,
});

export const WorkspaceSchedulerStateSchema = z
  .strictObject({
    committedVersion: version,
    cursors: z.record(nonempty, TrajectoryCursorSchema),
    syncCursors: z.record(nonempty, version),
    handoffSummary: HandoffSummarySchema.optional(),
  })
  .refine(
    (state) =>
      Object.values(state.syncCursors).every(
        (cursor) => cursor <= state.committedVersion,
      ) && (state.handoffSummary?.version ?? 0) <= state.committedVersion,
  );
export type WorkspaceSchedulerState = z.infer<
  typeof WorkspaceSchedulerStateSchema
>;

export const SemanticChangeSchema = z.strictObject({
  id: z.string().regex(/^s[1-9]\d*$/),
  status: SemanticStatusSchema,
  text: nonempty,
  previousStatus: SemanticStatusSchema.optional(),
});
export type SemanticChange = z.infer<typeof SemanticChangeSchema>;

export const VerificationErrorCodeSchema = z.enum([
  "INVALID_FRONTMATTER",
  "UNINITIALIZED_WORKSPACE",
  "ARCHIVE_IMMUTABLE",
  "EPISODIC_MUTATION_FORBIDDEN",
  "SEMANTIC_DELETION_FORBIDDEN",
  "SEMANTIC_MUTATION_FORBIDDEN",
  "DUPLICATE_BLOCK_ID",
  "MISSING_TRAJECTORY_REF",
  "BROKEN_TRAJECTORY_REF",
  "BROKEN_ANCHOR_REF",
  "MISSING_ASSET_FILE",
  "UNGROUNDED_SEMANTIC_ENTRY",
  "MALFORMED_SECTION_STRUCTURE",
]);
export type VerificationErrorCode = z.infer<typeof VerificationErrorCodeSchema>;
export const VerificationErrorSchema = z.strictObject({
  code: VerificationErrorCodeSchema,
  message: nonempty,
  file: nonempty.optional(),
  blockId: nonempty.optional(),
});
export type VerificationError = z.infer<typeof VerificationErrorSchema>;

export const VerificationResultSchema = z.discriminatedUnion("valid", [
  z.strictObject({
    valid: z.literal(true),
    errors: z.tuple([]),
    semanticChanges: z.array(SemanticChangeSchema),
  }),
  z.strictObject({
    valid: z.literal(false),
    errors: z.array(VerificationErrorSchema).min(1),
  }),
]);
export type VerificationResult = z.infer<typeof VerificationResultSchema>;
