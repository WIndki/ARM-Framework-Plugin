import path from "node:path";
import { ArmRuntime, asRecord, hasErrorCode } from "@windki/arm-core";
import { z } from "zod";
import {
  createDshTrajectoryReader,
  type DshRuntimeOptions,
  DshSessionResolver,
} from "./reader";

export const name = "arm-memory";
// 不声明强服务依赖，避免在精简 profile 中阻断插件加载。
export const inject = [] as const;

export interface CordisContext {
  on(event: string, handler: (...args: readonly unknown[]) => unknown): unknown;
  effect?(setup: () => undefined | (() => unknown)): unknown;
  inject?(
    services: readonly string[],
    callback: (ctx: CordisContext) => unknown,
  ): unknown;
  get?<T>(key: string): T;
}

const sessionSchema = z
  .object({
    id: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    workspaceRoot: z.string().min(1).optional(),
    path: z.string().min(1).optional(),
    filename: z.string().min(1).optional(),
  })
  .passthrough();

function sessionFrom(value: unknown) {
  const record = asRecord(value);
  if (!record) return undefined;
  const agent = asRecord(record.agent);
  const session =
    asRecord(record.session) ?? asRecord(agent?.session) ?? record;
  const parsed = sessionSchema.safeParse(session);
  if (!parsed.success) return undefined;
  return {
    id:
      parsed.data.id ??
      parsed.data.sessionId ??
      (typeof agent?.sessionId === "string" ? agent.sessionId : undefined),
    cwd:
      parsed.data.cwd ??
      parsed.data.workspaceRoot ??
      (typeof record.cwd === "string" ? record.cwd : undefined),
    path: parsed.data.path ?? parsed.data.filename,
  };
}

function asDisposer(value: unknown): (() => void) | undefined {
  return typeof value === "function" ? (value as () => void) : undefined;
}

function extractMiddleware(eventOrNext?: unknown, maybeNext?: unknown) {
  const next =
    typeof maybeNext === "function"
      ? (maybeNext as () => Promise<unknown> | unknown)
      : typeof eventOrNext === "function"
        ? (eventOrNext as () => Promise<unknown> | unknown)
        : undefined;
  const event = typeof eventOrNext === "function" ? undefined : eventOrNext;
  return { event, next };
}

function appendDeltaMessages(
  messages: readonly unknown[],
  delta: string,
): unknown[] {
  // 将增量上下文追加在当前轮次末尾（最后一轮 user 消息前），保持历史对话前缀 KV 缓存不变。
  const deltaMessage = {
    role: "user",
    content: [{ type: "text", text: delta }],
  };
  const last = asRecord(messages.at(-1));
  if (last?.role === "user")
    return [...messages.slice(0, -1), deltaMessage, messages.at(-1)];
  return [...messages, deltaMessage];
}

export function apply(ctx: CordisContext, options?: DshRuntimeOptions): void {
  const injectedRuntime =
    options?.runtime ?? ctx.get?.<ArmRuntime>("armRuntime");
  const runtimes = new Map<string, Promise<ArmRuntime>>();
  const resolver = new DshSessionResolver(
    options?.dshHome === undefined ? {} : { dshHome: options.dshHome },
  );
  const registered = new Set<string>();
  let activeSessions: unknown = ctx.get?.<unknown>("sessions");
  let activeSourceId = options?.sourceId ?? "dsh";
  let activeFilename = options?.filename;
  let activeWorkspaceRoot = process.cwd();

  const settle = (task: Promise<unknown>) => {
    void task.catch((cause: unknown) => {
      process.emitWarning(
        cause instanceof Error ? cause : new Error(String(cause)),
      );
    });
  };

  const resolveScope = (event?: unknown) => {
    const value = sessionFrom(event) ?? sessionFrom(activeSessions);
    const workspaceRoot = value?.cwd ?? activeWorkspaceRoot;
    const sourceId = options?.sourceId ?? value?.id ?? activeSourceId;
    const filename = value?.path ?? activeFilename;
    const sessionId = value?.id ?? sourceId;
    return { workspaceRoot, sourceId, filename, sessionId };
  };

  const resolveRuntime = (workspaceRoot: string): Promise<ArmRuntime> => {
    if (injectedRuntime) return Promise.resolve(injectedRuntime);
    const resolvedRoot = path.resolve(workspaceRoot);
    let pending = runtimes.get(resolvedRoot);
    if (!pending) {
      pending = ArmRuntime.create({ workspaceRoot: resolvedRoot });
      runtimes.set(resolvedRoot, pending);
    }
    return pending;
  };

  const ensureReader = async (
    runtime: ArmRuntime,
    sourceId: string,
    filename?: string,
  ): Promise<void> => {
    let resolvedFile = filename;
    if (!resolvedFile) {
      try {
        resolvedFile = await resolver.resolve(sourceId);
      } catch (cause) {
        if (hasErrorCode(cause, "ENOENT")) return;
        throw cause;
      }
    }
    const key = `${runtime.vault.workspaceRoot}::${sourceId}::${resolvedFile}`;
    if (registered.has(key)) return;
    runtime.registerReader(
      createDshTrajectoryReader({ sourceId, filename: resolvedFile }),
    );
    registered.add(key);
    activeSourceId = sourceId;
    activeFilename = resolvedFile;
  };

  const initialSession = sessionFrom(activeSessions);
  if (initialSession?.cwd) activeWorkspaceRoot = initialSession.cwd;
  if (initialSession?.id)
    activeSourceId = options?.sourceId ?? initialSession.id;
  activeFilename ??= initialSession?.path;
  if (injectedRuntime && activeFilename) {
    settle(ensureReader(injectedRuntime, activeSourceId, activeFilename));
  }

  ctx.inject?.(["sessions"], (sub) => {
    activeSessions = sub.get?.<unknown>("sessions") ?? activeSessions;
    const info = sessionFrom(activeSessions);
    if (info?.cwd) activeWorkspaceRoot = info.cwd;
    if (info?.id) activeSourceId = options?.sourceId ?? info.id;
    if (info?.path) activeFilename = info.path;
  });

  const beforeStep = async (
    eventOrNext?: unknown,
    maybeNext?: unknown,
  ): Promise<unknown> => {
    const { event, next } = extractMiddleware(eventOrNext, maybeNext);
    const decision = next ? await next() : undefined;
    const { workspaceRoot, sourceId, filename, sessionId } =
      resolveScope(event);
    const runtime = await resolveRuntime(workspaceRoot);
    await ensureReader(runtime, sourceId, filename);
    const delta = await runtime.pullDelta("dsh", sessionId);
    if (delta === null) return decision;
    const decisionRecord = asRecord(decision);
    if (decisionRecord && Array.isArray(decisionRecord.messages)) {
      return {
        ...decisionRecord,
        messages: appendDeltaMessages(decisionRecord.messages, delta),
      };
    }
    return decisionRecord
      ? { ...decisionRecord, prependContext: delta }
      : { prependContext: delta };
  };

  const notifyForEvent = (event?: unknown) => {
    const { workspaceRoot, sourceId, filename } = resolveScope(event);
    settle(
      (async () => {
        const runtime = await resolveRuntime(workspaceRoot);
        await ensureReader(runtime, sourceId, filename);
        await runtime.notifyTrajectory(sourceId);
      })(),
    );
  };

  const onPostExecute = async (
    eventOrNext?: unknown,
    maybeNext?: unknown,
  ): Promise<unknown> => {
    const { event, next } = extractMiddleware(eventOrNext, maybeNext);
    try {
      return next ? await next() : undefined;
    } finally {
      notifyForEvent(event);
    }
  };

  const ownedDisposers = new Set<() => void>();
  const registerDisposable = (handle: unknown): (() => void) | undefined => {
    const dispose = asDisposer(handle);
    if (dispose) ownedDisposers.add(dispose);
    return dispose;
  };

  registerDisposable(ctx.on("agent/pre-step", beforeStep));
  registerDisposable(ctx.on("tools/post-execute", onPostExecute));
  registerDisposable(ctx.on("tools/result", (event) => notifyForEvent(event)));
  registerDisposable(ctx.on("turn/end", (event) => notifyForEvent(event)));
  registerDisposable(
    ctx.on("agent/turn-stopping", (event) => notifyForEvent(event)),
  );
  registerDisposable(
    ctx.on("agent/created", (agent) => {
      const agentRecord = asRecord(agent);
      const agentCtx = asRecord(agentRecord?.ctx);
      if (!agentCtx || typeof agentCtx.on !== "function") return;
      const typedAgentCtx = agentCtx as unknown as CordisContext;
      const disposeAgentPre = asDisposer(
        typedAgentCtx.on("agent/pre-step", (decision, next) =>
          beforeStep(
            agentRecord,
            typeof decision === "function" ? decision : next,
          ),
        ),
      );
      const disposeTurnEnd = asDisposer(
        typedAgentCtx.on("turn/end", () => notifyForEvent(agentRecord)),
      );
      const disposeToolResult = asDisposer(
        typedAgentCtx.on("tools/result", () => notifyForEvent(agentRecord)),
      );
      const cleanupAgent = () => {
        disposeAgentPre?.();
        disposeTurnEnd?.();
        disposeToolResult?.();
      };
      ownedDisposers.add(cleanupAgent);
      typedAgentCtx.effect?.(() => () => {
        ownedDisposers.delete(cleanupAgent);
        cleanupAgent();
        return undefined;
      });
    }),
  );

  ctx.effect?.(() => () => {
    for (const dispose of ownedDisposers) dispose();
    ownedDisposers.clear();
    const drains = injectedRuntime
      ? [injectedRuntime.drain(2000)]
      : [...runtimes.values()].map((pending) =>
          pending.then((runtime) => runtime.drain(2000)),
        );
    const settled = Promise.all(drains);
    settle(settled);
    return settled;
  });
}

export { DshJsonlNormalizer } from "./normalizer";
export type {
  DshRuntimeOptions,
  DshSessionResolverOptions,
  DshTrajectoryReaderOptions,
} from "./reader";
export {
  createDshTrajectoryReader,
  DshSessionResolver,
  DshZstdTrajectoryReader,
} from "./reader";
