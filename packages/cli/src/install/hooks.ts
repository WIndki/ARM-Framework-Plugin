import { existsSync } from "node:fs";
import path from "node:path";
import {
  asRecord,
  isArmHookCommand,
  isClaudeArmPluginKey,
  readOptionalText,
} from "@windki/arm-core";
import {
  type InstallHostReport,
  parseJsonRecord,
  resolvePackageDir,
  writeJsonFile,
} from "./shared";

function stripHookGroups(
  existingList: unknown[],
  host: "claude" | "codex",
): unknown[] {
  const next: unknown[] = [];
  let changed = false;
  for (const group of existingList) {
    const record = asRecord(group);
    if (!record || !Array.isArray(record.hooks)) {
      next.push(group);
      continue;
    }
    const kept = record.hooks.filter(
      (item) => !isArmHookCommand(asRecord(item)?.command, host),
    );
    if (kept.length === record.hooks.length) next.push(group);
    else {
      changed = true;
      if (kept.length > 0) next.push({ ...record, hooks: kept });
    }
  }
  return changed ? next : existingList;
}

const hookActions = {
  claude: {
    UserPromptSubmit: "UserPromptSubmit",
    PostToolUse: "PostToolUse",
    Stop: "Stop",
    SessionEnd: "SessionEnd",
  },
  codex: { UserPromptSubmit: "pull", Stop: "notify" },
};

export async function installOrUninstallHooks(
  host: "claude" | "codex",
  action: "install" | "uninstall",
  filename: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const data = parseJsonRecord(await readOptionalText(filename), filename);
  const hooks = { ...asRecord(data.hooks) };
  let changed = false;
  if (action === "install") {
    const script = path.join(
      resolvePackageDir(`@windki/arm-${host}`),
      "dist",
      "hook.js",
    );
    if (!existsSync(script))
      throw new Error(`Built host hook missing: ${script}`);
    for (const [event, argument] of Object.entries(hookActions[host])) {
      const existing = hooks[event];
      const kept = Array.isArray(existing)
        ? stripHookGroups(existing, host)
        : [];
      hooks[event] = [
        ...kept,
        {
          hooks: [
            {
              type: "command",
              command: `node "${script}" ${argument}`,
              timeout: 10,
            },
          ],
        },
      ];
    }
    changed = true;
  } else {
    for (const [event, existing] of Object.entries(hooks)) {
      if (!Array.isArray(existing)) continue;
      const kept = stripHookGroups(existing, host);
      if (kept === existing) continue;
      changed = true;
      if (kept.length) hooks[event] = kept;
      else delete hooks[event];
    }
    if (host === "claude") {
      const plugins = { ...asRecord(data.enabledPlugins) };
      const keys = Object.keys(plugins).filter(isClaudeArmPluginKey);
      if (keys.length) {
        changed = true;
        for (const key of keys) delete plugins[key];
        if (Object.keys(plugins).length) data.enabledPlugins = plugins;
        else delete data.enabledPlugins;
      }
    }
  }
  if (changed && !dryRun) {
    if (Object.keys(hooks).length) data.hooks = hooks;
    else delete data.hooks;
    await writeJsonFile(filename, data);
  }
  return {
    host,
    status: !changed
      ? "skipped"
      : dryRun
        ? "planned"
        : action === "install"
          ? "applied"
          : "removed",
    targetPath: filename,
    detail: changed
      ? `${action}ed ARM integration in ${filename}`
      : `No ARM entries in ${filename}`,
    warnings:
      host === "codex" && action === "install" && changed
        ? [
            "Codex requires user trust approval for hooks (/hooks or desktop settings).",
          ]
        : [],
  };
}
