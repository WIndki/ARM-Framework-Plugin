import type { HookRegistryLike } from "@windki/arm-core";
import { NotifyTrajectoryRequestSchema } from "@windki/arm-core";
import { z } from "zod";

export const HermesHookInputSchema = z.object({
  workspaceRoot: z.string().min(1),
  sessionId: z.string().min(1),
  filename: z.string().min(1).optional(),
  sourceId: z.string().min(1).optional(),
  dbPath: z.string().min(1).optional(),
});

export function registerHermesHooks(registry: HookRegistryLike): void {
  registry.register(
    "hermes:pull",
    HermesHookInputSchema,
    async (value, client) => ({
      delta: await client.pullDelta({
        workspaceRoot: value.workspaceRoot,
        sessionId: value.sessionId,
        host: "hermes",
      }),
    }),
  );
  registry.register(
    "hermes:notify",
    HermesHookInputSchema,
    async (value, client) => {
      await client.notifyTrajectory(
        NotifyTrajectoryRequestSchema.parse({
          workspaceRoot: value.workspaceRoot,
          filename: value.filename ?? "state.db",
          sourceId: value.sourceId ?? `state.db#session:${value.sessionId}`,
          host: "hermes",
          readerOptions: {
            sessionId: value.sessionId,
            ...(value.dbPath !== undefined ? { dbPath: value.dbPath } : {}),
          },
        }),
      );
      return { ok: true };
    },
  );
  registry.register(
    "hermes:drain",
    HermesHookInputSchema,
    async (value, client) => {
      await client.drain({
        workspaceRoot: value.workspaceRoot,
        sessionId: value.sessionId,
        timeoutMs: 2000,
      });
      return { ok: true };
    },
  );
}
