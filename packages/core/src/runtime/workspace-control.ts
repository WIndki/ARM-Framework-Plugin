import { access } from "node:fs/promises";
import path from "node:path";
import { type ArmConfig, loadArmConfig } from "@/config/arm-config";
import { hasErrorCode } from "@/fs/fs-utils";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import type { WorkspaceSchedulerState } from "@/types/domain";
import { conflictError } from "@/types/http-error";
import { DrainRequestSchema } from "@/types/request";
import { ObsidianVault } from "@/vault/obsidian-vault";
import { ProvenanceVerifier } from "@/verifier/provenance-verifier";
import type { ArmDaemonClient } from "./daemon-client";
import type { RuntimeStatus, WorkspaceRequest } from "./daemon-protocol";
import { StateStore } from "./state-store";
import { summarizeRuntimeDiagnostics, TelemetryCollector } from "./telemetry";

type WorkspaceControlOptions = WorkspaceRequest & {
  stateRoot?: string;
  config?: Pick<ArmConfig, "enabled" | "memoryScope">;
};

async function resolveWorkspace(options: WorkspaceControlOptions) {
  const config =
    options.config ??
    (await loadArmConfig(options.workspaceRoot, options.stateRoot));
  const vault = new ObsidianVault({
    workspaceRoot: options.workspaceRoot,
    memoryScope: config.memoryScope,
    ...(options.sessionId !== undefined && { sessionId: options.sessionId }),
  });
  return {
    config,
    vault,
    stateDirectory: path.join(vault.memoryDirectory, ".state"),
  };
}

export async function readWorkspaceStatus(
  options: WorkspaceControlOptions & {
    busy?: boolean;
    daemonRunning?: boolean;
  },
): Promise<RuntimeStatus> {
  const { config, stateDirectory } = await resolveWorkspace(options);
  const [state, records] = await Promise.all([
    new StateStore(stateDirectory).read(),
    new TelemetryCollector(stateDirectory).read(),
  ]);
  const busy = options.busy ?? false;
  return {
    ...state,
    enabled: config.enabled,
    busy,
    diagnostics: summarizeRuntimeDiagnostics({
      enabled: config.enabled,
      busy,
      state,
      records,
      ...(options.daemonRunning !== undefined && {
        daemonRunning: options.daemonRunning,
      }),
    }),
  };
}

export async function readWorkspaceTelemetry(options: WorkspaceControlOptions) {
  const { stateDirectory } = await resolveWorkspace(options);
  return new TelemetryCollector(stateDirectory).read();
}

export async function drainWorkspace(
  options: WorkspaceControlOptions & { timeoutMs?: number },
  client: Pick<ArmDaemonClient, "status" | "drain">,
): Promise<void> {
  const { stateRoot: _stateRoot, config: _config, ...scope } = options;
  const request = DrainRequestSchema.parse(scope);
  const { config, stateDirectory, vault } = await resolveWorkspace(options);
  if (await client.status()) {
    const initialized = await access(vault.activeFilename).then(
      () => true,
      (cause: unknown) => {
        if (hasErrorCode(cause, "ENOENT")) return false;
        throw cause;
      },
    );
    // 守护进程会在启动工作区运行时创建记忆文件。
    if (initialized) {
      await client.drain(request);
      return;
    }
  }
  if (!config.enabled) return;
  const { cursors } = await new StateStore(stateDirectory).read();
  assertNoPendingTrajectories(cursors);
}

export function assertNoPendingTrajectories(
  cursors: WorkspaceSchedulerState["cursors"],
): void {
  const pending = Object.entries(cursors).filter(
    ([, cursor]) => cursor.scheduledUnit > cursor.completedUnit,
  );
  if (pending.length)
    throw conflictError(
      "PENDING_TRAJECTORIES",
      "Unfinished trajectories require notification: " +
        pending.map(([sourceId]) => sourceId).join(", "),
    );
}

export async function verifyWorkspaceReadonly(
  options: WorkspaceControlOptions,
  readers: readonly NativeTrajectoryReader[] = [],
) {
  const { vault } = await resolveWorkspace(options);
  try {
    const snapshot = await vault.readSnapshot();
    return new ProvenanceVerifier(vault).verify(snapshot, snapshot, readers, {
      mode: "snapshot",
    });
  } catch (cause) {
    if (
      !hasErrorCode(cause, "ENOENT") ||
      typeof cause !== "object" ||
      cause === null ||
      !("path" in cause) ||
      cause.path !== vault.activeFilename
    )
      throw cause;
    return {
      valid: false as const,
      errors: [
        {
          code: "UNINITIALIZED_WORKSPACE" as const,
          message:
            "Workspace memories are uninitialized. Missing " +
            path.join(vault.memoryDirectory, "memories.md"),
        },
      ],
    };
  }
}
