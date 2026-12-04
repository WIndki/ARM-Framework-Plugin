import type { Readable } from "node:stream";
import { registerClaudeHooks } from "@arm/adapter-claude";
import { registerCodexHooks } from "@arm/adapter-codex";
import { registerHermesHooks } from "@arm/adapter-hermes";
import {
  type ArmDaemonClient,
  DrainRequestSchema,
  type HookRegistryLike,
  NotifyTrajectoryRequestSchema,
  PullDeltaRequestSchema,
  readBoundedJsonInput,
} from "@arm/core";
import type { z } from "zod";

export class HookRegistry implements HookRegistryLike {
  private readonly handlers = new Map<
    string,
    (input: unknown, client: ArmDaemonClient, host: string) => Promise<unknown>
  >();

  register<T>(
    event: string,
    schema: z.ZodType<T>,
    handler: (
      input: T,
      client: ArmDaemonClient,
      host: string,
    ) => Promise<unknown>,
  ): void {
    if (this.handlers.has(event))
      throw new Error(`Duplicate hook event: ${event}`);
    this.handlers.set(event, async (input, client, host) =>
      handler(schema.parse(input), client, host),
    );
  }

  async run(
    host: string,
    event: string,
    input: unknown,
    client: ArmDaemonClient,
  ): Promise<unknown> {
    const handler =
      this.handlers.get(`${host}:${event}`) ?? this.handlers.get(event);
    if (!handler) throw new Error(`Unknown hook event: ${event}`);
    return handler(input, client, host);
  }
}

export function createDefaultHookRegistry(): HookRegistry {
  const hooks = new HookRegistry();
  hooks.register(
    "pull",
    PullDeltaRequestSchema.omit({ host: true }),
    async (input, client, host) => ({
      delta: await client.pullDelta({ ...input, host }),
    }),
  );
  hooks.register(
    "notify",
    NotifyTrajectoryRequestSchema,
    async (input, client) => {
      await client.notifyTrajectory(input);
      return { ok: true };
    },
  );
  hooks.register("drain", DrainRequestSchema, async (input, client) => {
    await client.drain(input);
    return { ok: true };
  });
  registerClaudeHooks(hooks);
  registerCodexHooks(hooks);
  registerHermesHooks(hooks);
  return hooks;
}

export async function readHookStdin(
  stdin: Readable,
  timeoutMs = 5000,
): Promise<unknown> {
  return readBoundedJsonInput(stdin, timeoutMs);
}
