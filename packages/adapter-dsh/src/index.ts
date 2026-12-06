import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import {
  type ArmRuntime,
  asRecord,
  hasErrorCode,
  normalizedPath,
  RuntimeSessions,
  SessionIdSchema,
} from "@windki/arm-core";
import { z } from "zod";
import {
  createDshTrajectoryReader,
  type DshRuntimeOptions,
  DshSessionResolver,
} from "./reader";

export const name = "arm-memory";
// 不声明强服务依赖，避免在精简 profile 中阻断插件加载。
export const inject = [] as const;
const transcriptRefreshMs = 250;

export interface CordisContext {
  on(event: string, handler: (...args: readonly unknown[]) => unknown): unknown;
  effect?(setup: () => undefined | (() => unknown)): unknown;
  inject?(
    services: readonly string[],
    callback: (ctx: CordisContext) => unknown,
  ): unknown;
  get?<T>(key: string): T;
}

const sessionSchema = z.looseObject({
  id: z.string().min(1).optional(),
  sessionId: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  workspaceRoot: z.string().min(1).optional(),
  path: z.string().min(1).optional(),
  filename: z.string().min(1).optional(),
});

function sessionFrom(value: unknown) {
  const record = asRecord(value);
  if (!record) return undefined;
  const agent = asRecord(record.agent);
  const session =
    asRecord(record.session) ?? asRecord(agent?.session) ?? record;
  const parsed = sessionSchema.safeParse(session);
  if (!parsed.success) return undefined;
  const headerCwd = asRecord(session.header)?.cwd;
  return {
    id:
      parsed.data.id ??
      parsed.data.sessionId ??
      (typeof agent?.sessionId === "string" ? agent.sessionId : undefined),
    cwd:
      parsed.data.cwd ??
      parsed.data.workspaceRoot ??
      (typeof headerCwd === "string" && headerCwd ? headerCwd : undefined) ??
      (typeof record.cwd === "string" ? record.cwd : undefined),
    path: parsed.data.path ?? parsed.data.filename,
  };
}

function asDisposer(value: unknown): (() => unknown) | undefined {
  return typeof value === "function" ? (value as () => unknown) : undefined;
}

function extractMiddleware(...args: readonly unknown[]) {
  const last = args.at(-1);
  const next = typeof last === "function" ? (last as () => unknown) : undefined;
  const event = args.find((arg) => typeof arg !== "function");
  return { event, next };
}

function appendDeltaMessages(
  messages: readonly unknown[],
  delta: string,
): unknown[] {
  // 将增量上下文追加在当前轮次末尾（最后一轮 user 消息前），保持历史对话前缀 KV 缓存不变。
  const deltaMessage = {
    id: randomUUID(),
    role: "user",
    source: { kind: "arm-memory", form: "recall" },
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
  const sessions = new RuntimeSessions(injectedRuntime);
  const resolver = new DshSessionResolver(
    options?.dshHome === undefined ? {} : { dshHome: options.dshHome },
  );
  type ReaderMetadata = { filename: string; revision?: string };
  const registered = new WeakMap<ArmRuntime, Map<string, ReaderMetadata>>();
  let activeSessions: unknown = ctx.get?.<unknown>("sessions");

  const settle = (task: Promise<unknown>) => {
    return task.catch((cause: unknown) => {
      process.emitWarning(
        cause instanceof Error ? cause : new Error(String(cause)),
      );
    });
  };

  const resolveScope = (event?: unknown) => {
    const active = sessionFrom(activeSessions);
    const value = sessionFrom(event);
    const sameSession = value?.id === undefined || value.id === active?.id;
    const workspaceRoot =
      value?.cwd ?? (sameSession ? active?.cwd : undefined) ?? process.cwd();
    const sessionId = SessionIdSchema.parse(
      value?.id ?? active?.id ?? options?.sourceId ?? "dsh",
    );
    const sourceId = sameSession ? (options?.sourceId ?? sessionId) : sessionId;
    const filename =
      value?.path ??
      (sameSession ? (active?.path ?? options?.filename) : undefined);
    const key = JSON.stringify([normalizedPath(workspaceRoot), sessionId]);
    return { workspaceRoot, sourceId, filename, sessionId, key };
  };
  type Scope = ReturnType<typeof resolveScope>;
  const transcriptChecks = new Map<
    string,
    { scope: Scope; timer?: NodeJS.Timeout; refreshAt: number }
  >();
  const childSessions = new Map<string, { closing?: Promise<void> }>();
  let disposed = false;

  const clearReaderMetadata = async (runtime: ArmRuntime) => {
    registered.delete(runtime);
  };

  const ensureReader = async (runtime: ArmRuntime, scope: Scope) => {
    const { workspaceRoot, key, sessionId, sourceId, filename } = scope;
    let resolvedFile = filename;
    if (!resolvedFile) {
      try {
        resolvedFile = await resolver.resolve(sessionId);
      } catch (cause) {
        if (hasErrorCode(cause, "ENOENT")) return undefined;
        throw cause;
      }
    }
    resolvedFile = path.resolve(runtime.vault.workspaceRoot, resolvedFile);
    let readers = registered.get(runtime);
    if (!readers) {
      readers = new Map();
      registered.set(runtime, readers);
    }
    const readerKey = JSON.stringify([key, sourceId]);
    const previous = readers.get(readerKey);
    if (previous?.filename === resolvedFile) return previous;
    const reader = createDshTrajectoryReader({
      sourceId,
      filename: resolvedFile,
    });
    await sessions.bindReader(workspaceRoot, sessionId, reader);
    const cached: ReaderMetadata = { filename: resolvedFile };
    readers.set(readerKey, cached);
    return cached;
  };

  ctx.inject?.(["sessions"], (sub) => {
    activeSessions = sub.get?.<unknown>("sessions") ?? activeSessions;
  });

  const beforeStep = async (
    scope: Scope,
    next: (() => unknown) | undefined,
  ): Promise<unknown> => {
    const { workspaceRoot, sessionId } = scope;
    const decision = next ? await next() : undefined;
    const delta = await sessions.run(workspaceRoot, sessionId, (runtime) =>
      runtime.pullDelta("dsh", sessionId),
    );
    if (delta == null) return decision;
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

  const notifyForScope = (scope: Scope) => {
    const { workspaceRoot, sessionId, sourceId } = scope;
    return sessions.run(workspaceRoot, sessionId, async (runtime) => {
      if (!runtime.config.enabled) return;
      const cached = await ensureReader(runtime, scope);
      if (!cached) return;
      const file = await stat(cached.filename, { bigint: true }).catch(
        (cause: unknown) => {
          if (hasErrorCode(cause, "ENOENT")) return undefined;
          throw cause;
        },
      );
      if (!file) return;
      const revision = [file.ino, file.size, file.mtimeNs, file.ctimeNs].join(
        ":",
      );
      if (revision === cached.revision) return;
      await runtime.notifyTrajectory(sourceId);
      cached.revision = revision;
    });
  };

  const refreshAfterFlush = (scope: Scope) => {
    if (disposed || childSessions.get(scope.key)?.closing) return;
    clearTimeout(transcriptChecks.get(scope.key)?.timer);
    const check: { scope: Scope; timer?: NodeJS.Timeout; refreshAt: number } = {
      scope,
      refreshAt: performance.now() + transcriptRefreshMs,
    };
    // DSH 会延迟写入轨迹，保留一次检查以读取随后写入的记录。
    check.timer = setTimeout(() => {
      if (transcriptChecks.get(scope.key) === check)
        transcriptChecks.delete(scope.key);
      void settle(notifyForScope(scope));
    }, transcriptRefreshMs).unref();
    transcriptChecks.set(scope.key, check);
    return notifyForScope(scope);
  };

  const refreshBeforeDrain = async (scope: Scope) => {
    const check = transcriptChecks.get(scope.key);
    transcriptChecks.delete(scope.key);
    if (check?.timer) {
      clearTimeout(check.timer);
      // 关闭会话前等宿主完成当前缓冲区的写入。
      const remaining = Math.ceil(check.refreshAt - performance.now());
      if (remaining > 0) await delay(remaining);
    }
    return settle(notifyForScope(check?.scope ?? scope));
  };

  const notifyForEvent = (event?: unknown, skipChild = false) =>
    settle(
      Promise.resolve().then(() => {
        if (disposed) return;
        const scope = resolveScope(event);
        if (!skipChild || !childSessions.has(scope.key))
          return refreshAfterFlush(scope);
      }),
    );

  const onPostExecute = async (
    ...args: readonly unknown[]
  ): Promise<unknown> => {
    const { event, next } = extractMiddleware(...args);
    try {
      return next ? await next() : undefined;
    } finally {
      void notifyForEvent(event);
    }
  };

  const ownedDisposers = new Set<() => unknown>();
  const registerDisposable = (handle: unknown) => {
    const dispose = asDisposer(handle);
    if (dispose) ownedDisposers.add(dispose);
    return dispose;
  };

  registerDisposable(
    ctx.on("agent/pre-step", (...args) => {
      const { event, next } = extractMiddleware(...args);
      const scope = resolveScope(event);
      return childSessions.has(scope.key) ? next?.() : beforeStep(scope, next);
    }),
  );
  registerDisposable(ctx.on("tools/post-execute", onPostExecute));
  registerDisposable(
    ctx.on("tools/result", (event) => notifyForEvent(event, true)),
  );
  registerDisposable(
    ctx.on("turn/end", (event) => notifyForEvent(event, true)),
  );
  registerDisposable(
    ctx.on("agent/turn-stopping", (event) => notifyForEvent(event)),
  );
  registerDisposable(
    ctx.on("session/event", (event) => notifyForEvent(event, true)),
  );
  registerDisposable(
    ctx.on("agent/created", (agent) => {
      if (disposed) return;
      const agentRecord = asRecord(agent);
      const agentCtx =
        asRecord(agentRecord?.ctx) ??
        asRecord(asRecord(agentRecord?.agent)?.ctx);
      if (!agentCtx || typeof agentCtx.on !== "function") return;
      const typedAgentCtx = agentCtx as unknown as CordisContext;
      const childScope = resolveScope(agentRecord);
      const { workspaceRoot, sessionId, key } = childScope;
      if (typedAgentCtx === ctx || childSessions.has(key)) return;
      const child: { closing?: Promise<void> } = {};
      childSessions.set(key, child);
      void settle(sessions.run(workspaceRoot, sessionId, async () => {}));
      const disposeAgentPre = asDisposer(
        typedAgentCtx.on("agent/pre-step", (...args) =>
          beforeStep(childScope, extractMiddleware(...args).next),
        ),
      );
      const notifyChild = () =>
        settle(Promise.resolve(refreshAfterFlush(childScope)));
      const disposeTurnEnd = asDisposer(
        typedAgentCtx.on("turn/end", notifyChild),
      );
      const disposeToolResult = asDisposer(
        typedAgentCtx.on("tools/result", notifyChild),
      );
      const disposeSessionEvent = asDisposer(
        typedAgentCtx.on("session/event", notifyChild),
      );
      const cleanupAgent = () => {
        child.closing ??= Promise.resolve().then(async () => {
          const handles = [
            disposeAgentPre,
            disposeTurnEnd,
            disposeToolResult,
            disposeSessionEvent,
          ];
          const results = await Promise.allSettled([
            ...handles.map(async (dispose) => dispose?.()),
            refreshBeforeDrain(childScope),
          ]);
          for (const result of results)
            if (result.status === "rejected")
              process.emitWarning(String(result.reason));
          await settle(
            sessions.endSession(workspaceRoot, sessionId, clearReaderMetadata),
          );
          childSessions.delete(key);
          ownedDisposers.delete(cleanupAgent);
        });
        return child.closing;
      };
      ownedDisposers.add(cleanupAgent);
      typedAgentCtx.effect?.(() => cleanupAgent);
    }),
  );

  ctx.effect?.(() => async () => {
    disposed = true;
    const finalChecks = [...transcriptChecks.values()]
      .filter(({ scope }) => !childSessions.has(scope.key))
      .map(({ scope }) => refreshBeforeDrain(scope));
    const disposals = [...ownedDisposers].map(async (dispose) => dispose());
    ownedDisposers.clear();
    const results = await Promise.allSettled([...disposals, ...finalChecks]);
    const closed = await sessions.close(clearReaderMetadata);
    for (const result of [...results, ...closed]) {
      if (result.status === "rejected")
        process.emitWarning(String(result.reason));
    }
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
