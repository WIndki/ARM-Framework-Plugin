import path from "node:path";
import { z } from "zod";
import {
  type ArmConfigOverrides,
  ArmConfigSchema,
  loadArmConfig,
} from "@/config/arm-config";
import { ArmHarness, memoryVersion } from "@/harness/arm-harness";
import { AiSdkMemorizerRunner } from "@/memorizer/ai-sdk-runner";
import { MemorizerAgent } from "@/memorizer/memorizer-agent";
import type { MemorizerRunner } from "@/memorizer/memorizer-runner";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import { ObsidianVault } from "@/vault/obsidian-vault";
import { AsyncScheduler } from "./async-scheduler";
import { DeltaSynchronizer } from "./delta-synchronizer";
import { SemanticChangelog } from "./semantic-changelog";
import { StateStore } from "./state-store";
import { summarizeRuntimeDiagnostics, TelemetryCollector } from "./telemetry";

export interface ArmRuntimeOptions {
  workspaceRoot: string;
  sessionId?: string;
  stateRoot?: string;
  config?: ArmConfigOverrides;
  runner?: MemorizerRunner;
}

export class ArmRuntime {
  readonly vault: ObsidianVault;
  readonly store: StateStore;
  readonly scheduler: AsyncScheduler;
  private readonly delta: DeltaSynchronizer;
  private readonly harness: ArmHarness;
  private readonly collector: TelemetryCollector;
  private readonly readers = new Map<string, NativeTrajectoryReader>();
  private readonly trajectoryFiles = new Map<string, string>();

  private constructor(
    readonly config: z.infer<typeof ArmConfigSchema>,
    options: ArmRuntimeOptions,
  ) {
    this.vault = new ObsidianVault({
      workspaceRoot: options.workspaceRoot,
      memoryScope: config.memoryScope,
      ...(options.sessionId !== undefined && { sessionId: options.sessionId }),
    });
    const directory = path.join(this.vault.memoryDirectory, ".state");
    this.store = new StateStore(directory);
    const changelog = new SemanticChangelog(directory);
    this.collector = new TelemetryCollector(directory);
    this.harness = new ArmHarness(
      this.vault,
      new MemorizerAgent(
        options.runner ?? new AiSdkMemorizerRunner(config),
        config.maxImageBytes,
      ),
      config,
    );
    this.scheduler = new AsyncScheduler(
      this.store,
      this.harness,
      changelog,
      this.collector,
      this.readers,
      this.trajectoryFiles,
    );
    this.delta = new DeltaSynchronizer(
      this.vault,
      this.store,
      changelog,
      this.collector,
      config.maxDeltaChars,
    );
  }

  static async create(options: ArmRuntimeOptions): Promise<ArmRuntime> {
    z.string().min(1).parse(options.workspaceRoot);
    const config = ArmConfigSchema.parse({
      ...(await loadArmConfig(options.workspaceRoot, options.stateRoot)),
      ...options.config,
    });
    const runtime = new ArmRuntime(config, options);
    if (config.enabled)
      await runtime.store.transaction(async (state) => {
        await runtime.vault.initialize();
        const snapshot = await runtime.vault.readSnapshot();
        const version = memoryVersion(snapshot.activeContent);
        if (version !== state.committedVersion) {
          if (
            state.committedVersion !== 0 ||
            Object.keys(state.cursors).length ||
            Object.keys(state.syncCursors).length
          )
            throw new Error("Memory version differs from scheduler state");
          state.committedVersion = version;
        }
      });
    return runtime;
  }

  registerReader(reader: NativeTrajectoryReader): void {
    z.string().min(1).parse(reader.sourceId);
    this.readers.set(reader.sourceId, reader);
    if (reader instanceof JsonlTrajectoryReader)
      this.trajectoryFiles.set(
        reader.sourceId,
        path.resolve(this.vault.workspaceRoot, reader.filename),
      );
    else this.trajectoryFiles.delete(reader.sourceId);
  }

  pullDelta(host: string, sessionId: string) {
    return this.config.enabled
      ? this.delta.pullDelta(host, sessionId)
      : Promise.resolve(null);
  }

  notifyTrajectory(sourceId: string) {
    return this.config.enabled
      ? this.scheduler.notify(sourceId)
      : Promise.resolve();
  }

  drain(timeoutMs = 30_000) {
    z.int().positive().max(2_147_483_647).parse(timeoutMs);
    return this.config.enabled
      ? this.scheduler.drain(timeoutMs)
      : Promise.resolve();
  }

  verify() {
    return this.store.transaction(async () => {
      const snapshot = await this.vault.readSnapshot();
      return this.harness.verifier.verify(snapshot, snapshot, [
        ...this.readers.values(),
      ]);
    });
  }

  async status() {
    const [state, records] = await Promise.all([
      this.store.readReadonly(),
      this.collector.readReadonly(),
    ]);
    const busy = this.scheduler.busy;
    return {
      enabled: this.config.enabled,
      busy,
      ...state,
      diagnostics: summarizeRuntimeDiagnostics({
        enabled: this.config.enabled,
        busy,
        state,
        records,
      }),
    };
  }

  telemetry() {
    return this.collector.read();
  }
}
