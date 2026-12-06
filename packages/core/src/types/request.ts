import { z } from "zod";

export const SessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]+$/u);
export const MAX_TIMEOUT_MS = 2_147_483_647;
export const TimeoutMsSchema = z.int().positive().max(MAX_TIMEOUT_MS);

export const WorkspaceRequestSchema = z.strictObject({
  workspaceRoot: z.string().trim().min(1),
  sessionId: SessionIdSchema.optional(),
});
export type WorkspaceRequest = z.infer<typeof WorkspaceRequestSchema>;

export const DrainRequestSchema = WorkspaceRequestSchema.extend({
  timeoutMs: TimeoutMsSchema.optional(),
});
export type DrainRequest = z.infer<typeof DrainRequestSchema>;
