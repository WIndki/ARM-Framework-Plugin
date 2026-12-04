import { rm } from "node:fs/promises";
import path from "node:path";
import { type ArmHarness, memoryVersion } from "@/harness/arm-harness";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import type { TrajectoryCursor } from "@/types/domain";
import type { SemanticChangelog } from "./semantic-changelog";
import type { StateStore } from "./state-store";
import { sanitizeErrorMessage, type TelemetryCollector } from "./telemetry";
import { WriterLock } from "./writer-lock";

const initialCursor: TrajectoryCursor = {
  completedUnit: 0,
  inflightUnit: 0,
  scheduledUnit: 0,
};

export class AsyncScheduler {
  private readonly queued = new Set<string>();
  private readonly batchLock: WriterLock;
  private worker: Promise<void> | undefined;
  private workerController: AbortController | undefined;
  private readonly failures = new Map<string, unknown>();
  private draining = 0;

  constructor(
    private readonly store: StateStore,
    private readonly harness: ArmHarness,
    private readonly changelog: SemanticChangelog,
    private readonly telemetry: TelemetryCollector,
    private readonly readers: ReadonlyMap<string, NativeTrajectoryReader>,
    private readonly trajectoryFiles: ReadonlyMap<string, string>,
  ) {
    this.batchLock = new WriterLock(path.join(store.directory, "batch.lock"));
  }

  get busy(): boolean {
    return (
      this.worker !== undefined || this.queued.size > 0 || this.draining > 0
    );
  }

  async notify(sourceId: string): Promise<void> {
    const started = performance.now();
    const reader = this.reader(sourceId);
    const unit = await reader.getLatestUnit();
    const lineLag = await this.store.transaction(async (state) => {
      const cursor = Object.hasOwn(state.cursors, sourceId)
        ? (state.cursors[sourceId] ?? initialCursor)
        : initialCursor;
      const scheduledUnit = Math.max(cursor.scheduledUnit, unit);
      Object.defineProperty(state.cursors, sourceId, {
        value: { ...cursor, scheduledUnit },
        enumerable: true,
        writable: true,
        configurable: true,
      });
      return scheduledUnit - cursor.completedUnit;
    });
    if (lineLag > 0) {
      this.failures.delete(sourceId);
      this.queued.add(sourceId);
      this.startWorker();
    }
    await this.telemetry.append("notify", {
      sourceId,
      lineLag,
      foregroundHookLatencyMs: performance.now() - started,
    });
  }

  async drain(timeoutMs: number): Promise<void> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    this.draining++;
    const finish = async () => {
      const state = await this.store.read();
      if (controller.signal.aborted) return;
      for (const [sourceId, cursor] of Object.entries(state.cursors)) {
        if (
          cursor.scheduledUnit > cursor.completedUnit &&
          this.readers.has(sourceId) &&
          !this.failures.has(sourceId)
        )
          this.queued.add(sourceId);
      }
      if (this.queued.size) this.startWorker();
      while (!controller.signal.aborted) {
        while (this.worker) await this.worker;
        if (this.failures.size)
          throw new AggregateError(
            this.failures.values(),
            "ARM scheduler has failed batches",
          );
        if (controller.signal.aborted) return;
        const finished = await this.batchLock.run(async () => {
          if (this.worker || controller.signal.aborted) return false;
          const { committedVersion, cursors } = await this.store.read();
          const pending = Object.entries(cursors).filter(
            ([, cursor]) => cursor.scheduledUnit > cursor.completedUnit,
          );
          if (pending.length)
            throw new Error(
              "Unfinished trajectories require notification: " +
                pending.map(([sourceId]) => sourceId).join(", "),
            );
          const text = await this.harness.agent.generateHandoffSummary(
            controller.signal,
          );
          if (text !== undefined && !controller.signal.aborted)
            await this.store.transaction(async (state) => {
              if (state.committedVersion === committedVersion)
                state.handoffSummary = {
                  text,
                  version: committedVersion,
                  updatedAt: new Date().toISOString(),
                };
            });
          return true;
        }, timeoutMs);
        if (finished && !this.worker) return;
      }
    };
    const work = finish().finally(() => {
      this.draining--;
    });
    void work.catch(() => {});
    try {
      await Promise.race([
        work,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            const error = new Error("Timed out draining ARM scheduler");
            // 已排队的进度保存在游标中，后续通知可以重新启动工作。
            this.queued.clear();
            this.workerController?.abort(error);
            controller.abort(error);
            reject(error);
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private reader(sourceId: string): NativeTrajectoryReader {
    const reader = this.readers.get(sourceId);
    if (!reader) throw new Error("Unregistered trajectory: " + sourceId);
    return reader;
  }

  private startWorker(): void {
    if (this.worker) return;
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
      if (signal.aborted) return;
      this.queued.delete(sourceId);
      try {
        await this.batchLock.run(async () => {
          try {
            await this.process(sourceId, signal);
          } catch (cause) {
            await this.store.transaction(async (state) => {
              const cursor = state.cursors[sourceId];
              if (cursor) cursor.inflightUnit = cursor.completedUnit;
            });
            throw cause;
          }
        }, 180_000);
        this.failures.delete(sourceId);
      } catch (cause) {
        if (signal.aborted && cause === signal.reason) return;
        this.failures.set(sourceId, cause);
        this.queued.delete(sourceId);
        if (!(cause instanceof RejectedBatch)) {
          try {
            const cursor = (await this.store.read()).cursors[sourceId];
            await this.telemetry.append("batch", {
              sourceId,
              outcome: "failed",
              lineLag: cursor ? cursor.scheduledUnit - cursor.completedUnit : 0,
              error: sanitizeErrorMessage(cause),
            });
          } catch (error) {
            this.failures.set(
              sourceId,
              new AggregateError([cause, error], "Batch and telemetry failed"),
            );
          }
        }
      }
    }
  }

  private async process(sourceId: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const started = performance.now();
    const reader = this.reader(sourceId);
    const { cursor, committedVersion, handoff } = await this.store.transaction(
      async (state) => {
        const cursor = state.cursors[sourceId] ?? initialCursor;
        return {
          cursor,
          committedVersion: state.committedVersion,
          handoff: state.handoffSummary?.text,
        };
      },
    );
    if (cursor.scheduledUnit <= cursor.completedUnit) return;
    const slice = await reader.readSince(
      cursor.completedUnit,
      cursor.byteOffset,
    );
    signal.throwIfAborted();
    if (slice.latestUnit < cursor.scheduledUnit)
      throw new Error("Trajectory truncated before scheduled unit");
    const complete = (cursor: TrajectoryCursor): TrajectoryCursor => ({
      completedUnit: slice.latestUnit,
      inflightUnit: slice.latestUnit,
      scheduledUnit: Math.max(cursor.scheduledUnit, slice.latestUnit),
      ...(slice.nextByteOffset !== undefined && {
        byteOffset: slice.nextByteOffset,
      }),
    });
    if (slice.entries.length === 0) {
      await this.store.transaction(async (state) => {
        state.cursors[sourceId] = complete(state.cursors[sourceId] ?? cursor);
      });
      await this.telemetry.append("batch", {
        sourceId,
        backgroundBatchLatencyMs: performance.now() - started,
      });
      return;
    }
    const committed = await this.store.transaction(async (state) => {
      const committed = await this.harness.vault.readSnapshot();
      if (memoryVersion(committed.activeContent) !== state.committedVersion)
        throw new Error("Memory version differs from scheduler state");
      const current = state.cursors[sourceId] ?? cursor;
      state.cursors[sourceId] = {
        ...current,
        inflightUnit: slice.latestUnit,
        scheduledUnit: Math.max(current.scheduledUnit, slice.latestUnit),
      };
      return committed;
    });
    const report = await this.harness.runBatch({
      sourceId,
      entries: slice.entries,
      ...(handoff !== undefined && { handoff }),
      committed,
      readers: [...this.readers.values()],
      trajectoryFiles: this.trajectoryFiles,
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
          state.cursors[sourceId] = complete(state.cursors[sourceId] ?? cursor);
        }),
    });
    const lineLag = await this.store.transaction(async (state) => {
      const current = state.cursors[sourceId] ?? cursor;
      if (report.outcome === "unchanged")
        state.cursors[sourceId] = complete(current);
      if (report.outcome === "rejected")
        state.cursors[sourceId] = {
          ...current,
          inflightUnit: current.completedUnit,
        };
      return (
        current.scheduledUnit -
        (report.outcome === "rejected"
          ? current.completedUnit
          : slice.latestUnit)
      );
    });
    await this.telemetry.append("batch", {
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
