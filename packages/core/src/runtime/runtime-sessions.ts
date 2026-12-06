import path from "node:path";
import { type ArmConfigOverrides, loadArmConfig } from "@/config/arm-config";
import { normalizedPath } from "@/fs/fs-utils";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import { ArmRuntime } from "./arm-runtime";
import { runtimeKey } from "./runtime-key";

type RetireSession = (runtime: ArmRuntime, sessionKey: string) => Promise<void>;

type RuntimeEntry = {
  readonly configKey: string;
  readonly runtime: Promise<ArmRuntime>;
  readonly sessionIds: Set<string>;
  readonly readers: Map<
    string,
    { sessionKey: string; reader: NativeTrajectoryReader }
  >;
  readonly retirements: Map<string, RetireSession>;
  ending?: Promise<void>;
  closed?: Promise<void>;
};

type SessionEntry = {
  readonly attachment: Promise<{ key: string; entry: RuntimeEntry }>;
  settled: Promise<unknown>;
  closing?: Promise<void>;
};

export class RuntimeSessions {
  private readonly runtimes = new Map<string, RuntimeEntry>();
  private readonly sessions = new Map<string, SessionEntry>();
  private closing?: Promise<PromiseSettledResult<void>[]>;

  constructor(
    private readonly injected?: ArmRuntime,
    private readonly overrides?: ArmConfigOverrides,
  ) {}

  private sessionKey(workspaceRoot: string, sessionId: string): string {
    return JSON.stringify([normalizedPath(workspaceRoot), sessionId]);
  }

  private async attach(
    workspaceRoot: string,
    sessionId: string,
    sessionKey: string,
  ) {
    if (
      this.injected?.config.memoryScope === "session" &&
      (normalizedPath(this.injected.vault.workspaceRoot) !==
        normalizedPath(workspaceRoot) ||
        path.basename(this.injected.vault.memoryDirectory) !== sessionId)
    )
      throw new RangeError(
        "Injected runtime belongs to a different workspace or session",
      );
    for (;;) {
      const config =
        this.injected?.config ??
        (await loadArmConfig(workspaceRoot, undefined, this.overrides));
      const key = this.injected
        ? "injected"
        : runtimeKey(workspaceRoot, config.memoryScope, sessionId);
      const configKey = JSON.stringify(config);
      let entry = this.runtimes.get(key);
      if (entry?.closed) {
        await entry.closed.catch(() => undefined);
        continue;
      }
      if (entry && entry.configKey !== configKey) {
        const closing = [...entry.sessionIds].map(
          (id) => this.sessions.get(id)?.closing,
        );
        if (closing.every((task) => task !== undefined)) {
          if (closing.length || entry.ending) {
            await Promise.allSettled([...closing, entry.ending]);
            continue;
          }
          const resolved = await entry.runtime.catch(() => undefined);
          if (
            this.runtimes.get(key) !== entry ||
            entry.closed ||
            entry.ending ||
            entry.sessionIds.size > 0
          )
            continue;
          if (!resolved?.scheduler.busy) {
            if (resolved && (entry.readers.size || entry.retirements.size)) {
              entry.closed = this.retireEntry(entry, resolved).finally(() => {
                this.runtimes.delete(key);
              });
              await entry.closed;
              continue;
            }
            this.runtimes.delete(key);
            entry = undefined;
          }
        }
      }
      if (!entry) {
        const runtime = this.injected
          ? Promise.resolve(this.injected)
          : ArmRuntime.create({
              workspaceRoot,
              sessionId,
              preloadedConfig: config,
            });
        entry = {
          configKey,
          runtime,
          sessionIds: new Set(),
          readers: new Map(),
          retirements: new Map(),
        };
        this.runtimes.set(key, entry);
        void runtime.catch(() => {
          if (this.runtimes.get(key)?.runtime === runtime)
            this.runtimes.delete(key);
        });
      }
      entry.sessionIds.add(sessionKey);
      return { key, entry };
    }
  }

  run<T>(
    workspaceRoot: string,
    sessionId: string,
    action: (runtime: ArmRuntime) => Promise<T>,
  ): Promise<T | undefined> {
    if (this.closing) return Promise.resolve(undefined);
    const key = this.sessionKey(workspaceRoot, sessionId);
    let session = this.sessions.get(key);
    if (session?.closing) return Promise.resolve(undefined);
    if (!session) {
      const attachment = this.attach(
        path.resolve(workspaceRoot),
        sessionId,
        key,
      );
      session = { attachment, settled: Promise.resolve() };
      this.sessions.set(key, session);
      void attachment
        .then(({ entry }) => entry.runtime)
        .catch(() => {
          const failed = this.sessions.get(key);
          if (failed?.attachment === attachment && !failed.closing)
            this.sessions.delete(key);
        });
    }
    const { attachment, settled } = session;
    const work = settled.then(async () =>
      action(await (await attachment).entry.runtime),
    );
    session.settled = work.then(
      () => undefined,
      () => undefined,
    );
    return work;
  }

  async bindReader(
    workspaceRoot: string,
    sessionId: string,
    reader: NativeTrajectoryReader,
  ): Promise<void> {
    const sessionKey = this.sessionKey(workspaceRoot, sessionId);
    const session = this.sessions.get(sessionKey);
    if (!session) throw new Error("Session is not attached to a runtime");
    const { entry } = await session.attachment;
    const runtime = await entry.runtime;
    if (!entry.sessionIds.has(sessionKey))
      throw new Error("Session has already ended");
    const previous = entry.readers.get(reader.sourceId);
    if (
      previous &&
      previous.sessionKey !== sessionKey &&
      entry.sessionIds.has(previous.sessionKey)
    )
      throw new Error(
        `Trajectory source is already in use: ${reader.sourceId}`,
      );
    if (previous?.reader === reader && previous.sessionKey === sessionKey)
      return;
    runtime.registerReader(reader);
    entry.readers.set(reader.sourceId, { sessionKey, reader });
    if (previous && previous.reader !== reader)
      await runtime.retireReader(previous.reader);
  }

  private async retireEntry(entry: RuntimeEntry, runtime: ArmRuntime) {
    try {
      const results = await Promise.allSettled(
        [...entry.retirements].map(async ([sessionKey, callback]) =>
          callback(runtime, sessionKey),
        ),
      );
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length)
        throw new AggregateError(failures, "Could not retire session readers");
    } finally {
      entry.retirements.clear();
      entry.readers.clear();
      await runtime.closeReaders();
    }
  }

  private end(
    key: string,
    session: SessionEntry,
    retire?: RetireSession,
  ): Promise<void> {
    session.closing ??= session.settled
      .then(async () => {
        const { key: cacheKey, entry } = await session.attachment;
        // 按顺序结束同一运行时中的会话，保证最后一个会话负责等待。
        const ending = (
          entry.ending?.catch(() => undefined) ?? Promise.resolve()
        ).then(async () => {
          const runtime = await entry.runtime;
          if (retire) entry.retirements.set(key, retire);
          // 共享运行时保留已结束会话的 reader，供最后一次 drain 处理积压。
          if (entry.sessionIds.size > 1) {
            entry.sessionIds.delete(key);
            return;
          }
          entry.closed = runtime
            .drain(2000)
            .finally(async () => {
              entry.sessionIds.delete(key);
              if (
                runtime.config.memoryScope === "workspace" &&
                runtime.scheduler.busy &&
                !this.closing
              )
                return;
              await this.retireEntry(entry, runtime);
            })
            .finally(() => {
              delete entry.closed;
              if (runtime.config.memoryScope === "session")
                this.runtimes.delete(cacheKey);
            });
          await entry.closed;
        });
        entry.ending = ending;
        try {
          await ending;
        } finally {
          if (entry.ending === ending) delete entry.ending;
        }
      })
      .finally(() => this.sessions.delete(key));
    return session.closing;
  }

  endSession(
    workspaceRoot: string,
    sessionId: string,
    retire?: RetireSession,
  ): Promise<void> {
    const key = this.sessionKey(workspaceRoot, sessionId);
    const session = this.sessions.get(key);
    return session ? this.end(key, session, retire) : Promise.resolve();
  }

  close(retire?: RetireSession) {
    if (this.closing) return this.closing;
    const tasks = [...this.sessions].map(([key, session]) =>
      this.end(key, session, retire),
    );
    this.closing = Promise.allSettled(tasks)
      .then(async (results) => {
        const deferred = await Promise.allSettled(
          [...this.runtimes.values()].map(async (entry) => {
            await entry.ending;
            const runtime = await entry.runtime;
            if (
              entry.readers.size ||
              entry.retirements.size ||
              (runtime.config.memoryScope === "workspace" &&
                entry.sessionIds.size === 0 &&
                runtime.scheduler.busy) ||
              (runtime === this.injected && tasks.length === 0)
            ) {
              await runtime
                .drain(2000)
                .finally(() => this.retireEntry(entry, runtime));
              return true;
            }
            return false;
          }),
        );
        for (const result of deferred) {
          if (result.status === "rejected") results.push(result);
          else if (result.value)
            results.push({ status: "fulfilled", value: undefined });
        }
        const runtime = this.injected;
        if (runtime && tasks.length === 0 && !this.runtimes.has("injected"))
          results.push(
            ...(await Promise.allSettled([
              runtime.drain(2000).finally(() => runtime.closeReaders()),
            ])),
          );
        return results;
      })
      .finally(() => this.runtimes.clear());
    return this.closing;
  }
}
