import { existsSync } from "node:fs";
import path from "node:path";
import {
  asRecord,
  isArmOpenClawPath,
  isOpenClawArmKey,
  readOptionalText,
} from "@windki/arm-core";
import {
  type InstallHostReport,
  parseJsonRecord,
  resolvePackageDir,
  writeJsonFile,
} from "./shared";

export async function installOrUninstallOpenClaw(
  action: "install" | "uninstall",
  configPath: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const data = parseJsonRecord(await readOptionalText(configPath), configPath);
  const openclawDir = resolvePackageDir("@windki/arm-openclaw");
  const plugins = { ...asRecord(data.plugins) };
  const load = { ...asRecord(plugins.load) };
  const paths = Array.isArray(load.paths) ? load.paths : [];
  const remaining = paths.filter(
    (item) => !isArmOpenClawPath(item, openclawDir),
  );

  if (action === "install") {
    const entrypoint = path.join(openclawDir, "dist", "index.js");
    if (!existsSync(entrypoint))
      throw new Error(
        `Built @windki/arm-openclaw entrypoint missing: ${entrypoint}`,
      );
    load.paths = [...remaining, openclawDir];
    const entries = { ...asRecord(plugins.entries) };
    const existing = { ...asRecord(entries["arm-memory"]) };
    delete existing.allowPromptInjection;
    entries["arm-memory"] = {
      ...existing,
      enabled: true,
      hooks: { ...asRecord(existing.hooks), allowConversationAccess: true },
    };
    plugins.load = load;
    plugins.entries = entries;
  } else {
    let changed = remaining.length !== paths.length;
    if (changed) {
      if (remaining.length) load.paths = remaining;
      else delete load.paths;
      if (Object.keys(load).length) plugins.load = load;
      else delete plugins.load;
    }
    for (const field of ["entries", "installs"]) {
      const records = { ...asRecord(plugins[field]) };
      const keys = Object.keys(records).filter(isOpenClawArmKey);
      if (!keys.length) continue;
      changed = true;
      for (const key of keys) delete records[key];
      if (Object.keys(records).length) plugins[field] = records;
      else delete plugins[field];
    }
    if (!changed)
      return {
        host: "openclaw",
        status: "skipped",
        targetPath: configPath,
        detail: `No ARM entries in ${configPath}`,
        warnings: [],
      };
  }
  if (Object.keys(plugins).length) data.plugins = plugins;
  else delete data.plugins;
  if (!dryRun) await writeJsonFile(configPath, data);
  return {
    host: "openclaw",
    status: dryRun ? "planned" : action === "install" ? "applied" : "removed",
    targetPath: configPath,
    detail: `${action}ed @windki/arm-openclaw in ${configPath}`,
    warnings: [],
  };
}
