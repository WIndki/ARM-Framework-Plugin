import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { hasErrorCode } from "@windki/arm-core";
import { z } from "zod";

export const HostStatusSchema = z.strictObject({
  id: z.enum(["dsh", "codex", "claude", "openclaw", "hermes"]),
  name: z.string(),
  detected: z.boolean(),
  installed: z.boolean(),
  targetPath: z.string(),
  installCommand: z.string(),
  uninstallCommand: z.string(),
  note: z.string(),
});
export type HostStatus = z.infer<typeof HostStatusSchema>;

const record = z.record(z.string(), z.unknown());

async function isPath(filename: string, kind: "file" | "directory") {
  try {
    const info = await stat(filename);
    return kind === "file" ? info.isFile() : info.isDirectory();
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return false;
    throw cause;
  }
}

async function readConfig(filename: string) {
  try {
    return record.parse(JSON.parse(await readFile(filename, "utf8")));
  } catch (cause) {
    if (hasErrorCode(cause, "ENOENT")) return undefined;
    throw cause;
  }
}

function hasMarker(value: unknown, marker: RegExp): boolean {
  if (typeof value === "string") return marker.test(value);
  if (Array.isArray(value))
    return value.some((item) => hasMarker(item, marker));
  if (value && typeof value === "object")
    return Object.entries(value).some(
      ([key, item]) => marker.test(key) || hasMarker(item, marker),
    );
  return false;
}

async function inspectDsh(directory: string) {
  const profiles = path.join(directory, "profiles");
  if (!(await isPath(profiles, "directory"))) return undefined;
  const entries = await readdir(profiles, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const filename = path.join(profiles, entry.name, "package.json");
    const config = await readConfig(filename);
    if (
      [
        config?.dependencies,
        config?.devDependencies,
        config?.optionalDependencies,
      ].some((dependencies) => hasMarker(dependencies, /^@windki\/arm-dsh$/u))
    ) {
      const dsh = config?.dsh;
      const profile =
        dsh &&
        typeof dsh === "object" &&
        "profile" in dsh &&
        typeof dsh.profile === "string"
          ? dsh.profile
          : entry.name;
      return { filename, profile };
    }
  }
  return undefined;
}

export async function inspectLocalHosts(
  workspaceRoot: string,
  homeDir = homedir(),
): Promise<HostStatus[]> {
  const dsh = path.resolve(homeDir, ".dsh");
  const codex = path.resolve(homeDir, ".codex");
  const claude = path.resolve(homeDir, ".claude");
  const openclaw = path.resolve(homeDir, ".openclaw");
  const hermes = path.resolve(homeDir, ".hermes");
  const codexTarget = path.join(codex, "hooks.json");
  const claudeTarget = path.join(claude, "settings.json");
  const workspaceClaude = path.resolve(
    workspaceRoot,
    ".claude",
    "settings.json",
  );
  const openclawTarget = path.join(openclaw, "openclaw.json");
  const hermesTarget = path.join(hermes, "plugins", "arm_memory_provider.py");
  const [
    dshPlugin,
    codexConfig,
    claudeConfig,
    localClaude,
    openclawConfig,
    hermesPlugin,
  ] = await Promise.all([
    inspectDsh(dsh),
    readConfig(codexTarget),
    readConfig(claudeTarget),
    readConfig(workspaceClaude),
    readConfig(openclawTarget),
    isPath(hermesTarget, "file"),
  ]);
  const claudeMarker = /arm-claude|\barm\s+hook\s+claude\b/iu;
  const workspaceInstalled =
    hasMarker(localClaude?.hooks, claudeMarker) ||
    hasMarker(localClaude?.enabledPlugins, claudeMarker);
  const definitions = [
    {
      id: "dsh",
      name: "DeepSeek Harness",
      directory: dsh,
      detected: dshPlugin !== undefined || (await isPath(dsh, "directory")),
      installed: dshPlugin !== undefined,
      targetPath:
        dshPlugin?.filename ??
        path.join(dsh, "profiles", "desktop", "package.json"),
      args: dshPlugin
        ? " --profile " + dshPlugin.profile
        : " --profile desktop",
      note: "Restart DeepSeek Harness after changing the profile.",
    },
    {
      id: "codex",
      name: "Codex",
      directory: codex,
      installed: hasMarker(
        codexConfig,
        /arm-codex|\barm\s+hook\s+codex\b|dist[\\/]hook\.js/iu,
      ),
      targetPath: codexTarget,
      args: "",
      note: "Review hook trust in Codex after installation.",
    },
    {
      id: "claude",
      name: "Claude Code",
      directory: claude,
      installed:
        workspaceInstalled ||
        hasMarker(claudeConfig?.hooks, claudeMarker) ||
        hasMarker(claudeConfig?.enabledPlugins, claudeMarker),
      targetPath: workspaceInstalled ? workspaceClaude : claudeTarget,
      args: workspaceInstalled ? " --scope workspace" : "",
      note: "Checks user and workspace settings.",
    },
    {
      id: "openclaw",
      name: "OpenClaw",
      directory: openclaw,
      installed: hasMarker(openclawConfig, /arm-memory|arm-openclaw/iu),
      targetPath: openclawTarget,
      args: "",
      note: "Restart OpenClaw to reload plugins.",
    },
    {
      id: "hermes",
      name: "Hermes",
      directory: hermes,
      installed: hermesPlugin,
      targetPath: hermesTarget,
      args: "",
      note: "Checks the installed Python memory provider.",
    },
  ];
  return Promise.all(
    definitions.map(async ({ directory, args, ...host }) =>
      HostStatusSchema.parse({
        ...host,
        detected:
          ("detected" in host && typeof host.detected === "boolean"
            ? host.detected
            : host.installed || (await isPath(directory, "directory"))) ||
          (host.id === "claude" && localClaude !== undefined),
        installCommand: "arm install " + host.id + args,
        uninstallCommand: "arm uninstall " + host.id + args,
      }),
    ),
  );
}
