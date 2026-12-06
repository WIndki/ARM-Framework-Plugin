import path from "node:path";
import { z } from "zod";
import {
  type ArmConfig,
  type ArmConfigOverrides,
  ArmConfigSchema,
  loadArmConfig,
} from "@/config/arm-config";
import { ArmHarness } from "@/harness/arm-harness";
import { AiSdkMemorizerRunner } from "@/memorizer/ai-sdk-runner";
import { MemorizerAgent } from "@/memorizer/memorizer-agent";
import type { MemorizerRunner } from "@/memorizer/memorizer-runner";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import { TimeoutMsSchema } from "@/types/request";
import { memoryVersion } from "@/vault/memory-document";
import { ObsidianVault } from "@/vault/obsidian-vault";
import { AsyncScheduler } from "./async-scheduler";
import { DeltaSynchronizer } from "./delta-synchronizer";
import { SemanticChangelog } from "./semantic-changelog";
import { StateStore } from "./state-store";
import { TelemetryCollector } from "./telemetry";
import {
  readWorkspaceStatus,
  readWorkspaceTelemetry,
} from "./workspace-control";

export interface ArmRuntimeOptions {
  workspaceRoot: string;
  sessionId?: string;
  stateRoot?: string;
  config?: ArmConfigOverrides;
  preloadedConfig?: ArmConfig;
  runner?: MemorizerRunner;
}

export class ArmRuntime {
  readonly vault: ObsidianVault;
  readonly store: StateStore;
  readonly scheduler: AsyncScheduler;
  private readonly delta: DeltaSynchronizer;
  private readonly harness: ArmHarness;
  private readonly scope: { workspaceRoot: string; sessionId?: string };
  private readonly readers = new Map<string, NativeTrajectoryReader>();

  private constructor(
    readonly config: ArmConfig,
    options: ArmRuntimeOptions,
  ) {
    this.scope = {
      workspaceRoot: options.workspaceRoot,
      ...(options.sessionId !== undefined && { sessionId: options.sessionId }),
    };
    this.vault = new ObsidianVault({
      ...this.scope,
      memoryScope: config.memoryScope,
    });
    const directory = path.join(this.vault.memoryDirectory, ".state");
    this.store = new StateStore(directory);
    const changelog = new SemanticChangelog(directory);
    const collector = new TelemetryCollector(directory, this.store.lock);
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
      collector,
      this.readers,
    );
    this.delta = new DeltaSynchronizer(
      this.vault,
      this.store,
      changelog,
      collector,
      config.maxDeltaChars,
    );
  }

  static async create(options: ArmRuntimeOptions): Promise<ArmRuntime> {
    z.string().min(1).parse(options.workspaceRoot);
    const overrides = options.config ?? {};
    const config = options.preloadedConfig
      ? Object.keys(overrides).length === 0
        ? options.preloadedConfig
        : ArmConfigSchema.parse({ ...options.preloadedConfig, ...overrides })
      : await loadArmConfig(
          options.workspaceRoot,
          options.stateRoot,
          overrides,
        );
    const runtime = new ArmRuntime(config, options);
    if (config.enabled)
      await runtime.store.transaction(async (state) => {
        await runtime.vault.initialize();
        const version = memoryVersion(await runtime.vault.readActiveContent());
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
  }

  retireReader(reader: NativeTrajectoryReader): Promise<void> {
    return this.scheduler.retireReader(reader);
  }

  async closeReaders(): Promise<void> {
    const readers = [...this.readers.values()];
    const results = await Promise.allSettled(
      readers.map((reader) => this.retireReader(reader)),
    );
    const failures = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (failures.length)
      throw new AggregateError(failures, "Could not close trajectory readers");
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
    TimeoutMsSchema.parse(timeoutMs);
    return this.config.enabled
      ? this.scheduler.drain(timeoutMs)
      : Promise.resolve();
  }

  async verify() {
    const { snapshot, readers } = await this.store.lock.run(async () => ({
      snapshot: await this.vault.readSnapshot(),
      readers: [...this.readers.values()],
    }));
    return this.harness.verifier.verify(snapshot, snapshot, readers, {
      mode: "snapshot",
    });
  }

  status(daemonRunning?: boolean) {
    return readWorkspaceStatus({
      ...this.scope,
      config: this.config,
      busy: this.scheduler.busy,
      ...(daemonRunning !== undefined && { daemonRunning }),
    });
  }

  telemetry() {
    return readWorkspaceTelemetry({ ...this.scope, config: this.config });
  }
}
