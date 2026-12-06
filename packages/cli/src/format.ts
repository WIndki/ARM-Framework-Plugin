import type { ArmConfig, HostId, VerificationError } from "@windki/arm-core";
import type { RuntimeStatus } from "@windki/arm-core/contracts";
import { z } from "zod";
import type { InstallCommandOptions, InstallSummary } from "@/install/index";

const hostNames: Record<HostId, string> = {
  dsh: "DeepSeek Harness",
  codex: "Codex",
  claude: "Claude Code",
  openclaw: "OpenClaw",
  hermes: "Hermes",
};

const installLabels = {
  applied: "[OK] Installed",
  removed: "[OK] Removed",
  skipped: "[-] Skipped",
  planned: "[PLAN] Planned",
  failed: "[FAIL] Failed",
};

export function formatCliError(cause: unknown): string {
  if (cause instanceof z.ZodError)
    return cause.issues
      .map(({ path, message }) => `${path.join(".") || "input"}: ${message}`)
      .join("; ");
  return cause instanceof Error ? cause.message : String(cause);
}

export function formatInstallProgress({
  index,
  total,
  host,
  action,
}: Parameters<NonNullable<InstallCommandOptions["onProgress"]>>[0]): string {
  const verb = action === "install" ? "Installing" : "Uninstalling";
  return `[${index}/${total}] ${verb} ARM for ${hostNames[host]}...`;
}

export function formatInstallSummary(
  summary: InstallSummary,
  openUi: boolean,
): string {
  const counts = { applied: 0, removed: 0, skipped: 0, planned: 0, failed: 0 };
  const lines: string[] = [];
  for (const result of summary.results) {
    counts[result.status]++;
    const label = installLabels[result.status];
    const host = hostNames[result.host];
    const detail =
      result.status === "skipped" ? result.detail : result.targetPath;
    lines.push(`${label} ${host}: ${detail}`);
    if (result.status === "failed") lines.push(`  ${result.detail}`);
    for (const warning of result.warnings) lines.push(`  ! ${warning}`);
  }
  const changes = summary.dryRun
    ? `${counts.planned} planned`
    : summary.action === "install"
      ? `${counts.applied} applied`
      : `${counts.removed} removed`;
  lines.push(
    `Done: ${changes}, ${counts.skipped} skipped, ${counts.failed} failed`,
  );
  if (summary.needsConfig && !summary.dryRun)
    lines.push(
      openUi
        ? "Opening the ARM WebUI to configure your API key."
        : "Run arm ui to configure your API key, or arm config set apiKey <key>.",
    );
  return lines.join("\n");
}

export function formatStatus(
  status: RuntimeStatus,
  workspaceRoot: string,
  memoryScope: ArmConfig["memoryScope"],
  sessionId?: string,
): string {
  let pending = 0;
  let lag = 0;
  for (const { scheduledUnit, completedUnit } of Object.values(
    status.cursors,
  )) {
    if (scheduledUnit <= completedUnit) continue;
    pending++;
    lag += scheduledUnit - completedUnit;
  }
  const {
    daemonRunning,
    lastBatchAt,
    lastBatchOutcome,
    lastBatchLatencyMs,
    lastError,
    hint,
  } = status.diagnostics;
  return [
    `Daemon: ${daemonRunning ? "running" : "not running"}`,
    `Memory: ${status.enabled ? "enabled" : "disabled"} (version ${status.committedVersion})`,
    `Workspace: ${workspaceRoot}`,
    `Scope: ${memoryScope}${memoryScope === "session" && sessionId ? ` (${sessionId})` : ""}`,
    `Pending trajectories: ${pending} (lag ${lag} units${status.busy ? ", processing" : ""})`,
    lastBatchAt
      ? `Last batch: ${lastBatchOutcome} at ${lastBatchAt} (${lastBatchLatencyMs} ms)`
      : "Last batch: none",
    `Diagnostics: ${lastError ?? hint ?? "none"}`,
    ...(lastError && hint ? [`  ${hint}`] : []),
  ].join("\n");
}

export function formatVerification(result: {
  readonly valid: boolean;
  readonly errors: readonly VerificationError[];
}): string {
  if (result.valid) return "✓ Memory vault verified";
  const { errors } = result;
  return [
    `✗ Memory vault verification failed (${errors.length} ${errors.length === 1 ? "error" : "errors"})`,
    ...errors.map(
      ({ code, file, blockId, message }) =>
        `  [${code}]${file ? ` ${file}` : ""}${blockId ? ` (${blockId})` : ""}: ${message}`,
    ),
  ].join("\n");
}

export function formatDaemon(info?: { pid: number; port: number }): string {
  return info
    ? `✓ ARM daemon running (pid ${info.pid}, port ${info.port})`
    : "ARM daemon is not running";
}

export function formatDaemonStop(stopped: boolean, running: boolean): string {
  if (stopped) return "✓ ARM daemon stopped";
  return running
    ? "! ARM daemon has active work and could not stop"
    : formatDaemon();
}

export function formatConfigUpdate(key: string, removed?: boolean): string {
  if (removed === undefined) return `✓ Updated ${key}`;
  return removed ? `✓ Removed ${key}` : `${key} is already unset`;
}

export function formatConfigEntry([key, value]: [string, unknown]): string {
  return `${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`;
}

export function formatWebUi(url: string): string {
  return `ARM WebUI listening at ${url} (press Ctrl+C to stop)`;
}
