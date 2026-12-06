import { statSync } from "node:fs";
import {
  type HostDirectoryOptions,
  HostIdSchema as InstallHostSchema,
  HostScopeSchema as InstallScopeSchema,
  loadArmConfig,
  resolveHostDirectory,
  resolveHostTarget,
  resolveStateRoot,
  supportsWorkspaceHost,
} from "@windki/arm-core";
import { z } from "zod";
import { formatCliError } from "@/format";
import { installOrUninstallDsh } from "./dsh";
import { installOrUninstallHermes } from "./hermes";
import { installOrUninstallHooks } from "./hooks";
import { installOrUninstallOpenClaw } from "./openclaw";
import {
  defaultRunCommand,
  type InstallEnvironment,
  type InstallHost,
  type InstallHostReport,
  type InstallScope,
  type RunCommand,
} from "./shared";

export {
  type CommandExecution,
  type InstallEnvironment,
  type InstallHost,
  type InstallHostReport,
  type InstallScope,
  resolvePackageDir,
} from "./shared";
export { InstallHostSchema, InstallScopeSchema };

export const InstallTargetSchema = z.enum([
  ...InstallHostSchema.options,
  "all",
]);
export type InstallTarget = z.infer<typeof InstallTargetSchema>;

export interface InstallCommandOptions {
  readonly action: "install" | "uninstall";
  readonly target: InstallTarget;
  readonly scope?: InstallScope;
  readonly workspaceRoot: string;
  readonly profile?: string;
  readonly dryRun?: boolean;
  readonly env?: InstallEnvironment;
  readonly onProgress?: (step: {
    readonly index: number;
    readonly total: number;
    readonly host: InstallHost;
    readonly action: "install" | "uninstall";
  }) => void;
}

export interface InstallSummary {
  readonly action: "install" | "uninstall";
  readonly scope: InstallScope;
  readonly dryRun: boolean;
  readonly needsConfig: boolean;
  readonly results: readonly InstallHostReport[];
}

function selectHosts(
  target: InstallTarget,
  scope: InstallScope,
  env: HostDirectoryOptions,
  failures: Map<InstallHost, { targetPath: string; cause: unknown }>,
): InstallHost[] {
  if (target !== "all") return [target];
  const hosts = InstallHostSchema.options;
  if (scope === "workspace") return hosts.filter(supportsWorkspaceHost);
  return hosts.filter((host) => {
    const targetPath = resolveHostDirectory(host, env);
    try {
      return statSync(targetPath, { throwIfNoEntry: false })?.isDirectory();
    } catch (cause) {
      failures.set(host, { targetPath, cause });
      return true;
    }
  });
}

export async function runInstallCommand(
  options: InstallCommandOptions,
): Promise<InstallSummary> {
  const { action, env, profile, workspaceRoot } = options;
  const scope = InstallScopeSchema.parse(options.scope ?? "user");
  const target = InstallTargetSchema.parse(options.target);
  if (
    scope === "workspace" &&
    target !== "all" &&
    !supportsWorkspaceHost(target)
  )
    throw new Error(`Workspace installation is unsupported for ${target}`);
  const dryRun = options.dryRun ?? false;
  const envSource = env?.env ?? process.env;
  const stateRoot = env?.stateRoot ?? resolveStateRoot(envSource);
  const failures = new Map<
    InstallHost,
    { targetPath: string; cause: unknown }
  >();
  const detected = selectHosts(target, scope, env ?? {}, failures);
  const results: InstallHostReport[] = [];
  const hosts = detected.length ? detected : InstallHostSchema.options;
  for (const [hostIndex, host] of hosts.entries()) {
    options.onProgress?.({
      index: hostIndex + 1,
      total: hosts.length,
      host,
      action,
    });
    const failure = failures.get(host);
    let targetPath = failure?.targetPath ?? workspaceRoot;
    try {
      if (failure) throw failure.cause;
      targetPath = resolveHostDirectory(host, env);
      const {
        directory,
        filename,
        profile: selectedProfile,
      } = await resolveHostTarget(host, {
        ...env,
        workspaceRoot,
        scope,
        ...(profile !== undefined && { profile }),
      });
      targetPath = filename;
      if (!detected.length && action === "install") {
        results.push({
          host,
          status: "skipped",
          targetPath,
          detail: "Host directory not found",
          warnings: [],
        });
        continue;
      }
      switch (host) {
        case "codex":
        case "claude":
          results.push(
            await installOrUninstallHooks(host, action, filename, dryRun),
          );
          break;
        case "dsh": {
          const dshEnv = { ...envSource, DSH_HOME: directory };
          const runCommand: RunCommand =
            env?.runCommand ??
            ((command, args, cwd) =>
              defaultRunCommand(command, args, cwd, dshEnv));
          results.push(
            await installOrUninstallDsh(
              action,
              filename,
              stateRoot,
              selectedProfile,
              dryRun,
              { runCommand, envSource: dshEnv },
            ),
          );
          break;
        }
        case "openclaw":
          results.push(
            await installOrUninstallOpenClaw(action, filename, dryRun),
          );
          break;
        case "hermes":
          results.push(
            await installOrUninstallHermes(action, filename, dryRun),
          );
          break;
      }
    } catch (cause) {
      if (target !== "all") throw cause;
      results.push({
        host,
        status: "failed",
        targetPath,
        detail: formatCliError(cause),
        warnings: [],
      });
    }
  }
  let needsConfig = false;
  if (
    action === "install" &&
    results.some(({ status }) => status === "applied" || status === "planned")
  ) {
    const effective = await loadArmConfig(workspaceRoot, stateRoot);
    needsConfig = !(effective.apiKey ?? envSource[effective.apiKeyEnv])?.trim();
  }
  return { action, scope, dryRun, needsConfig, results };
}
