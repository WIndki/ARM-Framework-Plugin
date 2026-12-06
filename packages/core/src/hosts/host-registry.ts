import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { hasErrorCode, normalizedPath, readOptionalText } from "@/fs/fs-utils";
import { asRecord } from "@/types/domain";
import {
  type HostDirectoryOptions,
  type HostId,
  HostIdSchema,
  type HostScope,
  type HostStatus,
  HostStatusSchema,
} from "./host-registry-schema";

const hosts = {
  dsh: { name: "DeepSeek Harness", directory: ".dsh", env: "DSH_HOME" },
  codex: {
    name: "Codex",
    directory: ".codex",
    env: "CODEX_HOME",
    filename: "hooks.json",
  },
  claude: {
    name: "Claude Code",
    directory: ".claude",
    env: "CLAUDE_CONFIG_DIR",
    filename: "settings.json",
  },
  openclaw: {
    name: "OpenClaw",
    directory: ".openclaw",
    env: "OPENCLAW_STATE_DIR",
    filename: "openclaw.json",
  },
  hermes: {
    name: "Hermes",
    directory: ".hermes",
    env: "HERMES_HOME",
    filename: "plugins/arm-memory/__init__.py",
  },
} as const;

export function resolveHostDirectory(
  id: HostId,
  options: HostDirectoryOptions = {},
): string {
  const host = hosts[id];
  const env =
    options.env ?? (options.homeDir === undefined ? process.env : undefined);
  return path.resolve(
    options[`${id}Home`] ??
      (env?.[host.env] ||
        path.join(options.homeDir ?? homedir(), host.directory)),
  );
}

export function supportsWorkspaceHost(id: HostId): id is "claude" | "codex" {
  return id === "claude" || id === "codex";
}

async function isPath(filename: string, kind: "file" | "directory") {
  try {
    const info = await stat(filename);
    return kind === "file" ? info.isFile() : info.isDirectory();
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return false;
    throw cause;
  }
}

export async function resolveHostTarget(
  id: HostId,
  options: HostDirectoryOptions & {
    workspaceRoot: string;
    scope?: HostScope;
    profile?: string;
  },
) {
  const host = hosts[id];
  const scope = supportsWorkspaceHost(id) ? (options.scope ?? "user") : "user";
  const directory =
    scope === "workspace"
      ? path.resolve(options.workspaceRoot, host.directory)
      : resolveHostDirectory(id, options);
  if ("filename" in host)
    return {
      directory,
      scope,
      filename: path.join(directory, host.filename),
      profile: undefined,
    };

  const profiles = path.join(directory, "profiles");
  const profile =
    options.profile !== undefined
      ? z.string().trim().min(1).parse(options.profile)
      : (await isPath(path.join(profiles, "desktop"), "directory"))
        ? "desktop"
        : "web";
  return {
    directory,
    scope,
    profile,
    filename: path.join(profiles, profile, "package.json"),
  };
}

export function readDshProfileBundles(
  config: Record<string, unknown>,
): string[] {
  const profile = asRecord(asRecord(config.dsh)?.profile);
  return Array.isArray(profile?.bundles)
    ? profile.bundles.filter((item): item is string => typeof item === "string")
    : [];
}

export function hasHostPackage(value: string, id: HostId) {
  return value
    .toLowerCase()
    .split(/[\\/\s"'@]+/u)
    .some((part) => part === `arm-${id}` || part === `adapter-${id}`);
}

export function isOpenClawArmKey(key: string): boolean {
  return key === "arm-memory" || hasHostPackage(key, "openclaw");
}

export function isArmOpenClawPath(
  item: unknown,
  openclawDir?: string,
): boolean {
  if (typeof item !== "string") return false;
  const name = path.posix.basename(item.replaceAll("\\", "/")).toLowerCase();
  return (
    name === "arm-openclaw" ||
    name === "adapter-openclaw" ||
    (openclawDir !== undefined &&
      normalizedPath(item) === normalizedPath(openclawDir))
  );
}

export function isClaudeArmPluginKey(key: string): boolean {
  return key.split("@", 1)[0] === "arm-memory" || hasHostPackage(key, "claude");
}

export function readDshArmDependencies(
  config: Record<string, unknown>,
): string[] {
  const dependencies = [
    config.dependencies,
    config.devDependencies,
    config.optionalDependencies,
  ].flatMap((section) => Object.keys(asRecord(section) ?? {}));
  return [
    ...new Set(dependencies.filter((name) => hasHostPackage(name, "dsh"))),
  ];
}

export function isArmHookCommand(
  command: unknown,
  id: "claude" | "codex",
): boolean {
  return (
    typeof command === "string" &&
    (new RegExp(
      String.raw`(?:^|[/\\\s"'])arm(?:\.(?:exe|cmd|bat))?["']?\s+hook\s+${id}(?=\s|$)`,
      "iu",
    ).test(command) ||
      new RegExp(
        String.raw`(?:^|[/\\\s"'])(?:arm|adapter)-${id}[/\\]dist[/\\]hook\.js(?=["'\s]|$)`,
        "iu",
      ).test(command))
  );
}

function hasArmHook(config: Record<string, unknown>, id: "claude" | "codex") {
  return Object.values(asRecord(config.hooks) ?? {}).some(
    (groups) =>
      Array.isArray(groups) &&
      groups.some((group) => {
        const hooks = asRecord(group)?.hooks;
        return (
          Array.isArray(hooks) &&
          hooks.some((hook) => isArmHookCommand(asRecord(hook)?.command, id))
        );
      }),
  );
}

async function readConfig(filename: string) {
  const content = await readOptionalText(filename);
  if (content === undefined) return undefined;
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(content));
  } catch (cause) {
    throw new Error(`Invalid host configuration in ${filename}`, { cause });
  }
}

async function inspectDshProfile(filename: string) {
  const config = await readConfig(filename);
  if (!config) return false;
  const registered = readDshProfileBundles(config).some((bundle) =>
    hasHostPackage(bundle, "dsh"),
  );
  // 旧版配置可能只有依赖声明，存在 bundles 时以启用列表为准。
  return (
    registered ||
    (asRecord(asRecord(config.dsh)?.profile)?.bundles === undefined &&
      readDshArmDependencies(config).length > 0)
  );
}

async function inspectOpenClaw(filename: string) {
  const plugins = asRecord((await readConfig(filename))?.plugins);
  const loadPaths = asRecord(plugins?.load)?.paths;
  return (
    [plugins?.entries, plugins?.installs].some((entries) =>
      Object.keys(asRecord(entries) ?? {}).some(isOpenClawArmKey),
    ) ||
    (Array.isArray(loadPaths) &&
      loadPaths.some((item) => isArmOpenClawPath(item)))
  );
}

export async function inspectLocalHosts(
  workspaceRoot: string,
  homeDir?: string,
): Promise<HostStatus[]> {
  const options = { workspaceRoot, ...(homeDir !== undefined && { homeDir }) };
  return Promise.all(
    HostIdSchema.options.map((id) => inspectHost(id, options)),
  );
}

type TargetOptions = Parameters<typeof resolveHostTarget>[1];
type HostTarget = Awaited<ReturnType<typeof resolveHostTarget>>;

async function inspectHost(
  id: HostId,
  options: TargetOptions,
): Promise<HostStatus> {
  const directory = resolveHostDirectory(id, options);
  let target: HostTarget = {
    directory,
    scope: "user",
    filename: directory,
    profile: undefined,
  };
  let detected = false;
  let installed = false;
  let note: string | undefined;
  try {
    target = await resolveHostTarget(id, options);
    detected = await isPath(directory, "directory");
    if (id === "dsh") {
      const found = await findInstalledDshProfile(target, options);
      installed = found !== undefined;
      target = found ?? target;
    } else if (supportsWorkspaceHost(id)) {
      const workspace = await resolveHostTarget(id, {
        ...options,
        scope: "workspace",
      });
      const userTarget = target;
      target = workspace;
      const local = await readConfig(target.filename);
      detected ||= local !== undefined;
      if (local && hasHookInstallation(local, id)) {
        installed = true;
      } else {
        target = userTarget;
        const user = await readConfig(target.filename);
        installed = user !== undefined && hasHookInstallation(user, id);
      }
    } else {
      installed =
        id === "openclaw"
          ? await inspectOpenClaw(target.filename)
          : await isPath(target.filename, "file");
    }
  } catch (cause) {
    detected = true;
    note = cause instanceof Error ? cause.message : String(cause);
  }
  const args =
    target.profile !== undefined
      ? ` --profile ${target.profile}`
      : target.scope === "workspace"
        ? " --scope workspace"
        : "";
  return HostStatusSchema.parse({
    id,
    name: hosts[id].name,
    detected: detected || installed,
    installed,
    targetPath: target.filename,
    installCommand: `arm install ${id}${args}`,
    uninstallCommand: `arm uninstall ${id}${args}`,
    ...(note !== undefined && { note }),
  });
}

function hasHookInstallation(
  config: Record<string, unknown>,
  id: "claude" | "codex",
) {
  return (
    hasArmHook(config, id) ||
    (id === "claude" &&
      Object.entries(asRecord(config.enabledPlugins) ?? {}).some(
        ([name, enabled]) => enabled === true && isClaudeArmPluginKey(name),
      ))
  );
}

async function findInstalledDshProfile(
  target: HostTarget,
  options: TargetOptions,
) {
  if (await inspectDshProfile(target.filename)) return target;
  const profiles = path.join(target.directory, "profiles");
  if (!(await isPath(profiles, "directory"))) return undefined;
  const entries = await readdir(profiles, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name === target.profile) continue;
    const candidate = await resolveHostTarget("dsh", {
      ...options,
      profile: entry.name,
    });
    if (await inspectDshProfile(candidate.filename)) return candidate;
  }
  return undefined;
}
