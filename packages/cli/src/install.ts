import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  asRecord,
  hasErrorCode,
  loadArmConfig,
  parseYamlRecord,
  resolveStateRoot,
  stringifyYamlRecord,
  writeTextAtomic,
} from "@windki/arm-core";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

export const InstallHostSchema = z.enum([
  "dsh",
  "codex",
  "claude",
  "openclaw",
  "hermes",
]);
export const InstallTargetSchema = z.enum([
  "dsh",
  "codex",
  "claude",
  "openclaw",
  "hermes",
  "all",
]);
export const InstallScopeSchema = z.enum(["user", "workspace"]);

export type InstallHost = z.infer<typeof InstallHostSchema>;
export type InstallTarget = z.infer<typeof InstallTargetSchema>;
export type InstallScope = z.infer<typeof InstallScopeSchema>;

export interface CommandExecution {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface InstallEnvironment {
  readonly homeDir?: string;
  readonly stateRoot?: string;
  readonly dshHome?: string;
  readonly codexHome?: string;
  readonly claudeHome?: string;
  readonly openclawHome?: string;
  readonly hermesHome?: string;
  readonly runCommand?: (
    command: string,
    args: readonly string[],
    cwd?: string,
  ) => Promise<CommandExecution>;
}

export interface InstallCommandOptions {
  readonly action: "install" | "uninstall";
  readonly target: InstallTarget;
  readonly scope?: InstallScope;
  readonly workspaceRoot: string;
  readonly profile?: string;
  readonly dryRun?: boolean;
  readonly env?: InstallEnvironment;
}

export interface InstallHostReport {
  readonly host: InstallHost;
  readonly status: "applied" | "removed" | "planned" | "skipped";
  readonly targetPath: string;
  readonly detail: string;
  readonly warnings: readonly string[];
}

export interface InstallSummary {
  readonly action: "install" | "uninstall";
  readonly scope: InstallScope;
  readonly dryRun: boolean;
  readonly needsConfig: boolean;
  readonly results: readonly InstallHostReport[];
}

export function resolvePackageDir(packageName: string): string {
  return path.dirname(require.resolve(`${packageName}/package.json`));
}

function resolveExecutable(command: string): string {
  if (path.isAbsolute(command)) return command;
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean)
      : [""];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
    if (existsSync(path.join(dir, command))) return path.join(dir, command);
  }
  return command;
}

async function defaultRunCommand(
  command: string,
  args: readonly string[],
  cwd?: string,
): Promise<CommandExecution> {
  const resolved = resolveExecutable(command);
  const isBatch =
    process.platform === "win32" && /\.(cmd|bat)$/iu.test(resolved);
  try {
    const result = await execFileAsync(
      isBatch ? "cmd.exe" : resolved,
      isBatch ? ["/d", "/c", resolved, ...args] : [...args],
      {
        cwd,
        encoding: "utf8",
        windowsHide: true,
      },
    );
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (cause) {
    const failure = cause as {
      code?: unknown;
      stdout?: unknown;
      stderr?: unknown;
      message?: unknown;
    };
    const exitCode =
      failure.code === "ENOENT"
        ? 127
        : typeof failure.code === "number"
          ? failure.code
          : 1;
    return {
      exitCode,
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr:
        typeof failure.stderr === "string"
          ? failure.stderr
          : String(failure.message ?? cause),
    };
  }
}

function isCommandMissing(result: CommandExecution): boolean {
  return (
    result.exitCode === 127 ||
    /not recognized|command not found|ENOENT/iu.test(result.stderr)
  );
}

async function readJsonRecord(
  filePath: string,
): Promise<{ exists: boolean; data: Record<string, unknown> }> {
  try {
    const content = await readFile(filePath, "utf8");
    const parsed = JSON.parse(content) as unknown;
    const record = asRecord(parsed);
    if (!record) throw new Error(`Expected JSON object in ${filePath}`);
    return { exists: true, data: { ...record } };
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return { exists: false, data: {} };
    throw cause;
  }
}

function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  return writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

function isArmHookCommand(command: unknown, marker: string): boolean {
  return (
    typeof command === "string" &&
    command.includes("hook.js") &&
    (command.includes(marker) ||
      command.includes(marker.replace("arm-", "adapter-")))
  );
}

function stripHookGroups(existingList: unknown, marker: string): unknown[] {
  if (!Array.isArray(existingList)) return [];
  const next: unknown[] = [];
  for (const group of existingList) {
    const groupRecord = asRecord(group);
    if (!groupRecord || !Array.isArray(groupRecord.hooks)) {
      next.push(group);
      continue;
    }
    const kept = groupRecord.hooks.filter(
      (item) => !isArmHookCommand(asRecord(item)?.command, marker),
    );
    if (kept.length > 0) next.push({ ...groupRecord, hooks: kept });
  }
  return next;
}

function mergeHookGroups(
  existingList: unknown,
  desiredCommand: string,
  marker: string,
  timeout = 10,
): unknown[] {
  // 先清除旧的 ARM 条目再追加当前配置，避免重复或跨组残留。
  const cleaned = stripHookGroups(existingList, marker);
  cleaned.push({
    hooks: [{ type: "command", command: desiredCommand, timeout }],
  });
  return cleaned;
}

async function applyHookFile(options: {
  action: "install" | "uninstall";
  dryRun: boolean;
  filePath: string;
  marker: string;
  events: ReadonlyArray<{ event: string; command: string; timeout?: number }>;
}): Promise<"applied" | "removed" | "planned" | "skipped"> {
  const { exists, data } = await readJsonRecord(options.filePath);
  if (options.action === "uninstall" && !exists) return "skipped";
  const hooks = asRecord(data.hooks) ? { ...asRecord(data.hooks) } : {};
  for (const item of options.events) {
    if (options.action === "install") {
      hooks[item.event] = mergeHookGroups(
        hooks[item.event],
        item.command,
        options.marker,
        item.timeout ?? 10,
      );
    } else {
      const remaining = stripHookGroups(hooks[item.event], options.marker);
      if (remaining.length > 0) hooks[item.event] = remaining;
      else delete hooks[item.event];
    }
  }
  if (Object.keys(hooks).length > 0) data.hooks = hooks;
  else delete data.hooks;
  if (!options.dryRun) await writeJsonFile(options.filePath, data);
  return options.dryRun
    ? "planned"
    : options.action === "install"
      ? "applied"
      : "removed";
}

function resolvePnpmInvocation(): { command: string; prefixArgs: string[] } {
  const onPath = resolveExecutable("pnpm");
  if (onPath !== "pnpm") return { command: onPath, prefixArgs: [] };
  const configured = process.env.DSH_PNPM_BIN;
  if (configured && existsSync(configured)) {
    return configured.endsWith(".cjs") || configured.endsWith(".js")
      ? { command: process.execPath, prefixArgs: [configured] }
      : { command: configured, prefixArgs: [] };
  }
  return { command: "pnpm", prefixArgs: [] };
}

function extractBundles(pkgData: Record<string, unknown>): string[] {
  const dshField = asRecord(pkgData.dsh);
  const profileField = asRecord(dshField?.profile);
  return Array.isArray(profileField?.bundles)
    ? profileField.bundles.filter(
        (item): item is string => typeof item === "string",
      )
    : [];
}

function toPnpmFileSpec(fromDir: string, targetPath: string): string {
  const rel = path.relative(fromDir, targetPath);
  const chosen = rel.length > 0 && !path.isAbsolute(rel) ? rel : targetPath;
  return `file:${chosen.replaceAll("\\", "/")}`;
}

async function readOptionalUtf8(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return null;
    throw error;
  }
}

async function updatePnpmWorkspaceCoreOverride(
  workspaceYamlPath: string,
  fileSpec: string | null,
): Promise<void> {
  const existingRaw = await readOptionalUtf8(workspaceYamlPath);
  if (fileSpec === null && existingRaw === null) return;
  const doc = existingRaw !== null ? { ...parseYamlRecord(existingRaw) } : {};
  const existingOverrides = asRecord(doc.overrides);

  if (fileSpec !== null) {
    if (doc.packages === undefined) {
      doc.packages = ["."];
    }
    doc.overrides = {
      ...(existingOverrides ?? {}),
      "@windki/arm-core": fileSpec,
    };
    await writeTextAtomic(workspaceYamlPath, stringifyYamlRecord(doc));
    return;
  }

  if (!existingOverrides || !("@windki/arm-core" in existingOverrides)) {
    return;
  }
  const nextOverrides = { ...existingOverrides };
  delete nextOverrides["@windki/arm-core"];
  if (Object.keys(nextOverrides).length > 0) {
    doc.overrides = nextOverrides;
  } else {
    delete doc.overrides;
  }
  if (Object.keys(doc).length === 0) {
    await rm(workspaceYamlPath, { force: true });
    return;
  }
  await writeTextAtomic(workspaceYamlPath, stringifyYamlRecord(doc));
}

async function installOrUninstallCodex(
  action: "install" | "uninstall",
  scope: InstallScope,
  workspaceRoot: string,
  codexHome: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const hooksPath =
    scope === "workspace"
      ? path.join(workspaceRoot, ".codex", "hooks.json")
      : path.join(codexHome, "hooks.json");
  const hookScript = path.join(
    resolvePackageDir("@windki/arm-codex"),
    "dist",
    "hook.js",
  );
  // 统一通过 hooks.json 挂载一次，避免与插件市场重复注册导致双倍触发。
  const status = await applyHookFile({
    action,
    dryRun,
    filePath: hooksPath,
    marker: "arm-codex",
    events: [
      { event: "UserPromptSubmit", command: `node "${hookScript}" pull` },
      { event: "Stop", command: `node "${hookScript}" notify` },
    ],
  });
  return {
    host: "codex",
    status,
    targetPath: hooksPath,
    detail:
      status === "skipped"
        ? `No existing ${hooksPath} to uninstall`
        : `${action}ed nested UserPromptSubmit and Stop hooks in ${hooksPath}`,
    warnings:
      status === "skipped"
        ? []
        : [
            "Codex requires user trust approval for hooks (/hooks or desktop settings); config.toml notify was left untouched.",
          ],
  };
}

async function installOrUninstallClaude(
  action: "install" | "uninstall",
  scope: InstallScope,
  workspaceRoot: string,
  claudeHome: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const settingsPath =
    scope === "workspace"
      ? path.join(workspaceRoot, ".claude", "settings.json")
      : path.join(claudeHome, "settings.json");
  const hookScript = path.join(
    resolvePackageDir("@windki/arm-claude"),
    "dist",
    "hook.js",
  );
  const status = await applyHookFile({
    action,
    dryRun,
    filePath: settingsPath,
    marker: "arm-claude",
    events: [
      {
        event: "UserPromptSubmit",
        command: `node "${hookScript}" UserPromptSubmit`,
      },
      { event: "PostToolUse", command: `node "${hookScript}" PostToolUse` },
      { event: "Stop", command: `node "${hookScript}" Stop` },
      { event: "SessionEnd", command: `node "${hookScript}" SessionEnd` },
    ],
  });
  return {
    host: "claude",
    status,
    targetPath: settingsPath,
    detail:
      status === "skipped"
        ? `No existing ${settingsPath} to uninstall`
        : `${action}ed Claude lifecycle hooks in ${settingsPath}`,
    warnings: [],
  };
}

async function packMonorepoDshTarballs(
  coreDir: string,
  dshDir: string,
  packDir: string,
  runCommand: NonNullable<InstallEnvironment["runCommand"]>,
): Promise<[string, string]> {
  await mkdir(packDir, { recursive: true });
  const existing = await readdir(packDir).catch(() => []);
  for (const name of existing) {
    if (name.endsWith(".tgz"))
      await rm(path.join(packDir, name), { force: true });
  }
  const { command, prefixArgs } = resolvePnpmInvocation();
  const packCore = await runCommand(
    command,
    [...prefixArgs, "pack", "--pack-destination", packDir],
    coreDir,
  );
  if (packCore.exitCode !== 0)
    throw new Error(
      `pnpm pack @windki/arm-core failed: ${packCore.stderr || packCore.stdout}`,
    );
  const packDsh = await runCommand(
    command,
    [...prefixArgs, "pack", "--pack-destination", packDir],
    dshDir,
  );
  if (packDsh.exitCode !== 0)
    throw new Error(
      `pnpm pack @windki/arm-dsh failed: ${packDsh.stderr || packDsh.stdout}`,
    );
  const files = await readdir(packDir);
  const coreTgz = files.find(
    (file) => file.includes("arm-core") && file.endsWith(".tgz"),
  );
  const dshTgz = files.find(
    (file) => file.includes("arm-dsh") && file.endsWith(".tgz"),
  );
  if (!coreTgz || !dshTgz)
    throw new Error(`Packed tarballs missing in ${packDir}`);
  return [path.join(packDir, coreTgz), path.join(packDir, dshTgz)];
}

async function installOrUninstallDsh(
  action: "install" | "uninstall",
  dshHome: string,
  stateRoot: string,
  requestedProfile: string | undefined,
  dryRun: boolean,
  runCommand: NonNullable<InstallEnvironment["runCommand"]>,
): Promise<InstallHostReport> {
  const warnings: string[] = [];
  const profile =
    requestedProfile ??
    (existsSync(path.join(dshHome, "profiles", "desktop")) ? "desktop" : "web");
  const profileDir = path.join(dshHome, "profiles", profile);
  const profilePkgPath = path.join(profileDir, "package.json");
  const workspaceYamlPath = path.join(profileDir, "pnpm-workspace.yaml");
  const dshPkgDir = resolvePackageDir("@windki/arm-dsh");
  const corePkgDir = resolvePackageDir("@windki/arm-core");
  const packDir = path.join(stateRoot, "tarballs");

  const { exists, data } = await readJsonRecord(profilePkgPath);
  if (action === "uninstall" && !exists) {
    return {
      host: "dsh",
      status: "skipped",
      targetPath: profilePkgPath,
      detail: `No existing ${profilePkgPath} to uninstall`,
      warnings: [],
    };
  }
  const pkgData = exists
    ? { ...data }
    : {
        name: `dsh-profile-${profile}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: [] } },
      };
  const deps = asRecord(pkgData.dependencies)
    ? { ...asRecord(pkgData.dependencies) }
    : {};

  if (!dryRun) {
    if (action === "install") {
      const previousPkgRaw = exists
        ? await readFile(profilePkgPath, "utf8")
        : null;
      const previousWorkspaceRaw = await readOptionalUtf8(workspaceYamlPath);
      await mkdir(profileDir, { recursive: true });
      const rawManifest = await readFile(
        path.join(dshPkgDir, "package.json"),
        "utf8",
      );
      const isMonorepoLocal =
        rawManifest.includes('"workspace:') ||
        rawManifest.includes('"catalog:');
      let targets: string[];
      let coreOverrideSpec: string | null = null;
      if (isMonorepoLocal) {
        const [coreTgz, dshTgz] = await packMonorepoDshTarballs(
          corePkgDir,
          dshPkgDir,
          packDir,
          runCommand,
        );
        // pnpm v10 从 pnpm-workspace.yaml 读取 overrides，本地安装时写入后在失败或卸载时清理。
        coreOverrideSpec = toPnpmFileSpec(profileDir, coreTgz);
        targets = [dshTgz];
      } else {
        targets = [dshPkgDir];
      }
      const cliTarget = targets[0] ?? dshPkgDir;
      try {
        if (!exists) await writeJsonFile(profilePkgPath, pkgData);
        await updatePnpmWorkspaceCoreOverride(
          workspaceYamlPath,
          coreOverrideSpec,
        );
        const cliTry = await runCommand(
          "dsh",
          ["plugin", "--profile", profile, "add", cliTarget],
          profileDir,
        );
        if (cliTry.exitCode !== 0) {
          if (!isCommandMissing(cliTry)) {
            throw new Error(
              `dsh plugin add failed (${cliTry.exitCode}): ${cliTry.stderr || cliTry.stdout}`,
            );
          }
          const { command, prefixArgs } = resolvePnpmInvocation();
          const addResult = await runCommand(
            command,
            [
              ...prefixArgs,
              "--dir",
              profileDir,
              "add",
              "--lockfile=false",
              ...targets,
            ],
            profileDir,
          );
          if (addResult.exitCode !== 0) {
            throw new Error(
              `DSH plugin install failed (${addResult.exitCode}): ${addResult.stderr || addResult.stdout}`,
            );
          }
        }
      } catch (error) {
        if (previousPkgRaw !== null) {
          await writeTextAtomic(profilePkgPath, previousPkgRaw);
        } else {
          await rm(profilePkgPath, { force: true });
        }
        if (previousWorkspaceRaw !== null) {
          await writeTextAtomic(workspaceYamlPath, previousWorkspaceRaw);
        } else {
          await rm(workspaceYamlPath, { force: true });
        }
        throw error;
      }
    } else {
      const cliRemove = await runCommand(
        "dsh",
        ["plugin", "--profile", profile, "remove", "@windki/arm-dsh"],
        profileDir,
      );
      if (cliRemove.exitCode !== 0) {
        if (!isCommandMissing(cliRemove)) {
          warnings.push(
            `dsh plugin remove returned ${cliRemove.exitCode}: ${(cliRemove.stderr || cliRemove.stdout).trim()}`,
          );
        } else if ("@windki/arm-dsh" in deps || "@windki/arm-core" in deps) {
          const toRemove = [
            ...("@windki/arm-dsh" in deps ? ["@windki/arm-dsh"] : []),
            ...("@windki/arm-core" in deps ? ["@windki/arm-core"] : []),
          ];
          const { command, prefixArgs } = resolvePnpmInvocation();
          const removeResult = await runCommand(
            command,
            [
              ...prefixArgs,
              "--dir",
              profileDir,
              "remove",
              "--lockfile=false",
              ...toRemove,
            ],
            profileDir,
          );
          if (removeResult.exitCode !== 0) {
            warnings.push(
              `pnpm remove @windki/arm-dsh returned ${removeResult.exitCode}: ${(removeResult.stderr || removeResult.stdout).trim()}`,
            );
          }
        }
      }
      await rm(packDir, { recursive: true, force: true });
      await updatePnpmWorkspaceCoreOverride(workspaceYamlPath, null);
    }

    const updated = { ...(await readJsonRecord(profilePkgPath)).data };
    const nextDsh = asRecord(updated.dsh) ? { ...asRecord(updated.dsh) } : {};
    const nextProfile = asRecord(nextDsh.profile)
      ? { ...asRecord(nextDsh.profile) }
      : {};
    const currentBundles = extractBundles(updated);
    nextProfile.bundles =
      action === "install"
        ? currentBundles.includes("@windki/arm-dsh")
          ? currentBundles
          : [...currentBundles, "@windki/arm-dsh"]
        : currentBundles.filter((item) => item !== "@windki/arm-dsh");
    nextDsh.profile = nextProfile;
    updated.dsh = nextDsh;
    await writeJsonFile(profilePkgPath, updated);
  }
  warnings.push(
    "User cordis.patch.yml was left untouched; restart DSH NEXT or reload profile to activate bundle.",
  );
  return {
    host: "dsh",
    status: dryRun ? "planned" : action === "install" ? "applied" : "removed",
    targetPath: profilePkgPath,
    detail: `${action}ed @windki/arm-dsh in DSH profile '${profile}'`,
    warnings,
  };
}

async function installOrUninstallOpenClaw(
  action: "install" | "uninstall",
  openclawHome: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const configPath = path.join(openclawHome, "openclaw.json");
  const { exists, data } = await readJsonRecord(configPath);
  if (action === "uninstall" && !exists) {
    return {
      host: "openclaw",
      status: "skipped",
      targetPath: configPath,
      detail: `No existing ${configPath} to uninstall`,
      warnings: [],
    };
  }
  const openclawDir = resolvePackageDir("@windki/arm-openclaw");
  const plugins = asRecord(data.plugins) ? { ...asRecord(data.plugins) } : {};
  const load = asRecord(plugins.load) ? { ...asRecord(plugins.load) } : {};
  const paths = Array.isArray(load.paths)
    ? load.paths.filter((item): item is string => typeof item === "string")
    : [];
  const entries = asRecord(plugins.entries)
    ? { ...asRecord(plugins.entries) }
    : {};

  if (action === "install") {
    if (!paths.includes(openclawDir)) paths.push(openclawDir);
    load.paths = paths;
    const existing = asRecord(entries["arm-memory"])
      ? { ...asRecord(entries["arm-memory"]) }
      : {};
    entries["arm-memory"] = {
      ...existing,
      enabled: true,
      allowPromptInjection: true,
    };
  } else {
    load.paths = paths.filter(
      (item) =>
        item !== openclawDir &&
        !item.endsWith("adapter-openclaw") &&
        !item.endsWith("arm-openclaw"),
    );
    delete entries["arm-memory"];
  }
  if (Array.isArray(load.paths) && load.paths.length > 0) plugins.load = load;
  else delete plugins.load;
  if (Object.keys(entries).length > 0) plugins.entries = entries;
  else delete plugins.entries;
  if (Object.keys(plugins).length > 0) data.plugins = plugins;
  else delete data.plugins;

  if (!dryRun) await writeJsonFile(configPath, data);
  return {
    host: "openclaw",
    status: dryRun ? "planned" : action === "install" ? "applied" : "removed",
    targetPath: configPath,
    detail: `${action}ed @windki/arm-openclaw with allowPromptInjection in ${configPath}`,
    warnings: [],
  };
}

async function installOrUninstallHermes(
  action: "install" | "uninstall",
  hermesHome: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const pluginsDir = path.join(hermesHome, "plugins");
  const targetProvider = path.join(pluginsDir, "arm_memory_provider.py");
  const targetConfig = path.join(pluginsDir, "arm_memory_config.json");
  if (
    action === "uninstall" &&
    !existsSync(targetProvider) &&
    !existsSync(targetConfig)
  ) {
    return {
      host: "hermes",
      status: "skipped",
      targetPath: targetProvider,
      detail: `No existing ${targetProvider} to uninstall`,
      warnings: [],
    };
  }
  const pkgDir = resolvePackageDir("@windki/arm-hermes");
  const sourceProvider = path.join(pkgDir, "python", "arm_memory_provider.py");
  const cliEntrypoint = path.join(
    resolvePackageDir("@windki/arm-cli"),
    "dist",
    "bin.js",
  );
  if (action === "install" && !existsSync(cliEntrypoint))
    throw new Error(
      `Built @windki/arm-cli entrypoint missing: ${cliEntrypoint}`,
    );

  if (!dryRun) {
    if (action === "install") {
      await mkdir(pluginsDir, { recursive: true });
      await copyFile(sourceProvider, targetProvider);
      await writeJsonFile(targetConfig, { cliEntrypoint });
    } else {
      await rm(targetProvider, { force: true });
      await rm(targetConfig, { force: true });
    }
  }
  return {
    host: "hermes",
    status: dryRun ? "planned" : action === "install" ? "applied" : "removed",
    targetPath: targetProvider,
    detail: `${action}ed Hermes Python MemoryProvider at ${targetProvider}`,
    warnings: [],
  };
}

function selectHosts(
  target: InstallTarget,
  scope: InstallScope,
  env: {
    dshHome: string;
    codexHome: string;
    claudeHome: string;
    openclawHome: string;
    hermesHome: string;
  },
): InstallHost[] {
  if (target !== "all") return [target];
  if (scope === "workspace") return ["codex", "claude"];
  const detected: InstallHost[] = [];
  if (existsSync(env.dshHome)) detected.push("dsh");
  if (existsSync(env.codexHome)) detected.push("codex");
  if (existsSync(env.claudeHome)) detected.push("claude");
  if (existsSync(env.openclawHome)) detected.push("openclaw");
  if (existsSync(env.hermesHome)) detected.push("hermes");
  return detected.length > 0
    ? detected
    : ["dsh", "codex", "claude", "openclaw", "hermes"];
}

export async function runInstallCommand(
  rawOptions: InstallCommandOptions,
): Promise<InstallSummary> {
  const scope = InstallScopeSchema.parse(rawOptions.scope ?? "user");
  const target = InstallTargetSchema.parse(rawOptions.target);
  const dryRun = rawOptions.dryRun ?? false;
  const homeDir = rawOptions.env?.homeDir ?? os.homedir();
  const stateRoot =
    rawOptions.env?.stateRoot ??
    resolveStateRoot({ ...process.env, HOME: homeDir, USERPROFILE: homeDir });
  const envPaths = {
    dshHome:
      rawOptions.env?.dshHome ??
      process.env.DSH_HOME ??
      path.join(homeDir, ".dsh"),
    codexHome:
      rawOptions.env?.codexHome ??
      process.env.CODEX_HOME ??
      path.join(homeDir, ".codex"),
    claudeHome:
      rawOptions.env?.claudeHome ??
      process.env.CLAUDE_CONFIG_DIR ??
      path.join(homeDir, ".claude"),
    openclawHome:
      rawOptions.env?.openclawHome ??
      process.env.OPENCLAW_STATE_DIR ??
      path.join(homeDir, ".openclaw"),
    hermesHome:
      rawOptions.env?.hermesHome ??
      process.env.HERMES_HOME ??
      path.join(homeDir, ".hermes"),
  };
  const runCommand = rawOptions.env?.runCommand ?? defaultRunCommand;
  const hosts = selectHosts(target, scope, envPaths);
  const results: InstallHostReport[] = [];

  for (const host of hosts) {
    switch (host) {
      case "codex":
        results.push(
          await installOrUninstallCodex(
            rawOptions.action,
            scope,
            rawOptions.workspaceRoot,
            envPaths.codexHome,
            dryRun,
          ),
        );
        break;
      case "claude":
        results.push(
          await installOrUninstallClaude(
            rawOptions.action,
            scope,
            rawOptions.workspaceRoot,
            envPaths.claudeHome,
            dryRun,
          ),
        );
        break;
      case "dsh":
        if (scope === "workspace") {
          results.push({
            host: "dsh",
            status: "skipped",
            targetPath: envPaths.dshHome,
            detail:
              "DSH plugins install per user profile; rerun with --scope user",
            warnings: [],
          });
        } else {
          results.push(
            await installOrUninstallDsh(
              rawOptions.action,
              envPaths.dshHome,
              stateRoot,
              rawOptions.profile,
              dryRun,
              runCommand,
            ),
          );
        }
        break;
      case "openclaw":
        results.push(
          await installOrUninstallOpenClaw(
            rawOptions.action,
            envPaths.openclawHome,
            dryRun,
          ),
        );
        break;
      case "hermes":
        results.push(
          await installOrUninstallHermes(
            rawOptions.action,
            envPaths.hermesHome,
            dryRun,
          ),
        );
        break;
    }
  }

  let needsConfig = false;
  if (rawOptions.action === "install") {
    const effective = await loadArmConfig(rawOptions.workspaceRoot, stateRoot);
    needsConfig = !(
      effective.apiKey ?? process.env[effective.apiKeyEnv]
    )?.trim();
  }
  return {
    action: rawOptions.action,
    scope,
    dryRun,
    needsConfig,
    results,
  };
}
