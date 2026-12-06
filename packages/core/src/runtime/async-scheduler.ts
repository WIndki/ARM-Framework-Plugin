import { rm } from "node:fs/promises";
import path from "node:path";
import type { ArmHarness } from "@/harness/arm-harness";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import type { TrajectoryCursor } from "@/types/domain";
import { memoryVersion } from "@/vault/memory-document";
import { stripArmDeltaBlocks } from "./delta-synchronizer";
import { sanitizeErrorMessage } from "./error-sanitize";
import type { SemanticChangelog } from "./semantic-changelog";
import type { StateStore } from "./state-store";
import type { TelemetryCollector } from "./telemetry";
import { assertNoPendingTrajectories } from "./workspace-control";
import { WriterLock } from "./writer-lock";

const initialCursor: TrajectoryCursor = {
  completedUnit: 0,
  scheduledUnit: 0,
};

function getCursor(cursors: Record<string, TrajectoryCursor>, source: string) {
  return (
    (Object.hasOwn(cursors, source) ? cursors[source] : undefined) ??
    initialCursor
  );
}

function setCursor(
  cursors: Record<string, TrajectoryCursor>,
  source: string,
  value: TrajectoryCursor,
): void {
  Object.defineProperty(cursors, source, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function isAbortCause(cause: unknown, reason: unknown): boolean {
  return (
    cause === reason ||
    (cause instanceof Error && cause.name === "AbortError") ||
    (cause instanceof AggregateError &&
      cause.errors.some((error) => isAbortCause(error, reason)))
  );
}

export class AsyncScheduler {
  private readonly queued = new Set<string>();
  private readonly batchLock: WriterLock;
  private worker: Promise<void> | undefined;
  private workerController: AbortController | undefined;
  private aborted = false;
  private activeSource: string | undefined;
  private readonly failures = new Map<string, unknown>();
  private readonly activeDrains = new Set<AbortController>();

  constructor(
    private readonly store: StateStore,
    private readonly harness: ArmHarness,
    private readonly changelog: SemanticChangelog,
    private readonly telemetry: TelemetryCollector,
    private readonly readers: Map<string, NativeTrajectoryReader>,
  ) {
    // 批次可能包含多次模型调用，使用独立的锁过期时间。
    this.batchLock = new WriterLock(
      path.join(store.directory, "batch.lock"),
      600_000,
    );
  }

  get busy(): boolean {
    return (
      this.worker !== undefined ||
      this.queued.size > 0 ||
      this.activeDrains.size > 0
    );
  }

  async retireReader(reader: NativeTrajectoryReader): Promise<void> {
    const registered = this.readers.get(reader.sourceId) === reader;
    if (registered) {
      this.readers.delete(reader.sourceId);
      this.queued.delete(reader.sourceId);
      this.failures.delete(reader.sourceId);
    }
    if (reader.close) {
      // 批次可能仍在读取已持有的 reader 引用。
      const worker = this.worker;
      if (worker) {
        void worker
          .finally(() => reader.close?.())
          .catch((cause: unknown) => {
            process.emitWarning(String(cause));
          });
      } else {
        await reader.close();
      }
    }
  }

  async notify(sourceId: string): Promise<void> {
    if (this.aborted) return;
    const started = performance.now();
    const reader = this.reader(sourceId);
    const unit = await reader.getLatestUnit();
    if (this.aborted) return;
    const lineLag = await this.store.transaction(async (state) => {
      if (this.aborted) return 0;
      const cursor = getCursor(state.cursors, sourceId);
      const scheduledUnit = Math.max(cursor.scheduledUnit, unit);
      setCursor(state.cursors, sourceId, { ...cursor, scheduledUnit });
      return scheduledUnit - cursor.completedUnit;
    });
    if (!this.aborted && lineLag > 0 && this.readers.get(sourceId) === reader) {
      this.failures.delete(sourceId);
      this.queued.add(sourceId);
      this.startWorker();
    }
    await this.recordTelemetry("notify", {
      sourceId,
      lineLag,
      foregroundHookLatencyMs: performance.now() - started,
    });
  }

  async drain(timeoutMs: number): Promise<void> {
    if (this.aborted) return;
    const controller = new AbortController();
    const retryableFailures = new Map(this.failures);
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.activeDrains.add(controller);
    const checkPending = (cursors: Record<string, TrajectoryCursor>) => {
      if (this.worker || this.queued.size || controller.signal.aborted)
        return false;
      // notify 可能已经保存游标，仍在等待写入锁释放。
      if (this.enqueuePending(cursors, retryableFailures) || this.failures.size)
        return false;
      assertNoPendingTrajectories(cursors);
      return true;
    };
    const finish = async () => {
      const state = await this.store.read();
      if (controller.signal.aborted) return;
      this.enqueuePending(state.cursors, retryableFailures);
      while (!controller.signal.aborted) {
        while (this.worker && !controller.signal.aborted) await this.worker;
        if (controller.signal.aborted) return;
        if (this.failures.size)
          throw new AggregateError(
            this.failures.values(),
            "ARM scheduler has failed batches",
          );
        const finished = await this.batchLock.run(
          async () => {
            if (this.worker || controller.signal.aborted) return false;
            const { committedVersion, cursors } = await this.store.read();
            if (!checkPending(cursors)) return false;
            const text = await this.harness.agent.generateHandoffSummary(
              controller.signal,
            );
            if (text !== undefined && !controller.signal.aborted) {
              const saved = await this.store.transaction(async (state) => {
                controller.signal.throwIfAborted();
                if (state.committedVersion !== committedVersion) return false;
                state.handoffSummary = {
                  text,
                  version: committedVersion,
                  updatedAt: new Date().toISOString(),
                };
                return true;
              });
              if (saved) this.harness.agent.markHandoffSaved();
            }
            if (controller.signal.aborted) return false;
            return checkPending((await this.store.read()).cursors);
          },
          timeoutMs,
          controller.signal,
        );
        if (finished && !this.worker) return;
      }
    };
    const work = finish().finally(() => {
      this.activeDrains.delete(controller);
    });
    void work.catch(() => {});
    try {
      await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener(
            "abort",
            () => reject(controller.signal.reason),
            { once: true },
          );
          timer = setTimeout(
            () =>
              controller.abort(new Error("Timed out draining ARM scheduler")),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  abort(reason: unknown = new Error("ARM scheduler was aborted")) {
    this.aborted = true;
    this.queued.clear();
    for (const controller of this.activeDrains) controller.abort(reason);
    this.workerController?.abort(reason);
    return this.worker;
  }

  private reader(sourceId: string): NativeTrajectoryReader {
    const reader = this.readers.get(sourceId);
    if (!reader) throw new Error(`Unregistered trajectory: ${sourceId}`);
    return reader;
  }

  private enqueuePending(
    cursors: Record<string, TrajectoryCursor>,
    retryableFailures: ReadonlyMap<string, unknown>,
  ): boolean {
    let pending = false;
    for (const [sourceId, cursor] of Object.entries(cursors)) {
      if (
        cursor.scheduledUnit <= cursor.completedUnit ||
        !this.readers.has(sourceId)
      )
        continue;
      pending = true;
      if (this.failures.has(sourceId)) {
        if (
          !retryableFailures.has(sourceId) ||
          this.failures.get(sourceId) !== retryableFailures.get(sourceId)
        )
          continue;
        this.failures.delete(sourceId);
      }
      if (
        this.activeSource !== sourceId ||
        this.workerController?.signal.aborted
      )
        this.queued.add(sourceId);
    }
    if (this.queued.size) this.startWorker();
    return pending;
  }

  private async recordTelemetry(
    ...args: Parameters<TelemetryCollector["append"]>
  ): Promise<void> {
    try {
      await this.telemetry.append(...args);
    } catch (cause) {
      process.emitWarning(String(cause));
    }
  }

  private startWorker(): void {
    if (this.aborted || this.worker) return;
    const controller = new AbortController();
    this.workerController = controller;
    this.worker = this.work(controller.signal).finally(() => {
      this.worker = undefined;
      this.workerController = undefined;
      if (this.queued.size) this.startWorker();
    });
  }

  private async work(signal: AbortSignal): Promise<void> {
    for (const sourceId of this.queued) {
      if (this.aborted || signal.aborted) return;
      this.queued.delete(sourceId);
      this.activeSource = sourceId;
      try {
        await this.batchLock.run(
          () => this.process(sourceId, signal),
          180_000,
          signal,
        );
        this.failures.delete(sourceId);
      } catch (cause) {
        if (signal.aborted && isAbortCause(cause, signal.reason)) return;
        if (!this.readers.has(sourceId)) continue;
        this.failures.set(sourceId, cause);
        if (!(cause instanceof RejectedBatch)) {
          try {
            const cursor = getCursor(
              (await this.store.read()).cursors,
              sourceId,
            );
            await this.recordTelemetry("batch", {
              sourceId,
              outcome: "failed",
              lineLag: cursor.scheduledUnit - cursor.completedUnit,
              error: sanitizeErrorMessage(cause),
            });
          } catch (error) {
            this.failures.set(
              sourceId,
              new AggregateError(
                [cause, error],
                "Batch and cursor read failed",
              ),
            );
          }
        }
      } finally {
        this.activeSource = undefined;
      }
    }
  }

  private async process(sourceId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const started = performance.now();
    const reader = this.readers.get(sourceId);
    if (!reader) return;
    const { cursors, committedVersion, handoffSummary } =
      await this.store.read();
    const cursor = getCursor(cursors, sourceId);
    const handoff = handoffSummary?.text;
    if (cursor.scheduledUnit <= cursor.completedUnit) return;
    const slice = await reader.readSince(
      cursor.completedUnit,
      cursor.byteOffset,
    );
    signal.throwIfAborted();
    if (slice.latestUnit < cursor.scheduledUnit)
      throw new Error("Trajectory truncated before scheduled unit");
    const unread = slice.entries.flatMap(stripArmDeltaBlocks);
    const entries = unread.slice(
      0,
      this.harness.agent.trajectoryBatchSize(sourceId, unread),
    );
    const batchEndUnit =
      entries.length < unread.length
        ? (entries.at(-1)?.unit ?? slice.latestUnit)
        : slice.latestUnit;
    const partial = batchEndUnit < slice.latestUnit;
    const complete = (cursor: TrajectoryCursor): TrajectoryCursor =>
      cursor.completedUnit >= batchEndUnit
        ? cursor
        : {
            completedUnit: batchEndUnit,
            scheduledUnit: Math.max(cursor.scheduledUnit, slice.latestUnit),
            ...(!partial &&
              slice.nextByteOffset !== undefined && {
                byteOffset: slice.nextByteOffset,
              }),
          };
    if (entries.length === 0) {
      await this.store.transaction(async (state) => {
        signal.throwIfAborted();
        setCursor(
          state.cursors,
          sourceId,
          complete(getCursor(state.cursors, sourceId)),
        );
      });
      await this.recordTelemetry("batch", {
        sourceId,
        backgroundBatchLatencyMs: performance.now() - started,
      });
      return;
    }
    const committed = await this.harness.vault.readSnapshot();
    if (memoryVersion(committed.activeContent) !== committedVersion)
      throw new Error("Memory version differs from scheduler state");
    let lineLag = 0;
    const report = await this.harness.runBatch({
      sourceId,
      entries,
      ...(handoff !== undefined && { handoff }),
      committed,
      readers: [...this.readers.values()],
      abortSignal: signal,
      commit: (snapshot, version, changes) =>
        this.store.transaction(async (state, onFailure) => {
          if (state.committedVersion !== committedVersion)
            throw new Error("Memory version changed during batch");
          const current = await this.harness.vault.readSnapshot();
          if (
            current.activeContent !== committed.activeContent ||
            Object.keys(current.archives).length !==
              Object.keys(committed.archives).length ||
            Object.entries(current.archives).some(
              ([name, content]) => committed.archives[name] !== content,
            )
          )
            throw new Error("Memory files changed during batch");
          signal.throwIfAborted();
          await this.harness.vault.commitSnapshot(snapshot);
          onFailure(async () => {
            await this.harness.vault.commitSnapshot(committed);
            if (snapshot.createdArchive)
              await rm(
                path.join(
                  this.harness.vault.memoryDirectory,
                  snapshot.createdArchive.filename,
                ),
                { force: true },
              );
          });
          await this.changelog.append({ version, changes }, onFailure);
          state.committedVersion = version;
          const next = complete(getCursor(state.cursors, sourceId));
          setCursor(state.cursors, sourceId, next);
          lineLag = next.scheduledUnit - next.completedUnit;
        }),
    });
    if (report.outcome !== "committed")
      lineLag = await this.store.transaction(async (state) => {
        signal.throwIfAborted();
        const current = getCursor(state.cursors, sourceId);
        const next =
          report.outcome === "unchanged"
            ? complete(current)
            : {
                ...current,
                scheduledUnit: Math.max(
                  current.scheduledUnit,
                  slice.latestUnit,
                ),
              };
        setCursor(state.cursors, sourceId, next);
        return next.scheduledUnit - next.completedUnit;
      });
    if (
      partial &&
      report.outcome !== "rejected" &&
      !this.aborted &&
      this.readers.get(sourceId) === reader
    )
      this.queued.add(sourceId);
    await this.recordTelemetry("batch", {
      sourceId,
      lineLag,
      outcome: report.outcome === "rejected" ? "rejected" : "ok",
      backgroundBatchLatencyMs: performance.now() - started,
      verificationPassCount: report.verificationPassCount,
      verificationRejectCount: report.verificationRejectCount,
      retryCount: report.retryCount,
      tokens: report.usage,
      ...(report.outcome === "rejected" && {
        error: sanitizeErrorMessage(
          report.errors
            .map((item) => `${item.code}: ${item.message}`)
            .join("; "),
        ),
      }),
    });
    if (report.outcome === "rejected")
      throw new RejectedBatch(
        "Memory batch rejected after verification retries: " +
          JSON.stringify(report.errors),
      );
  }
}

class RejectedBatch extends Error {}
