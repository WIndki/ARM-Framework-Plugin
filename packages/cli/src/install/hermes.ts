import { existsSync } from "node:fs";
import { copyFile, mkdir, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { hasErrorCode } from "@windki/arm-core";
import {
  type InstallHostReport,
  resolvePackageDir,
  writeJsonFile,
} from "./shared";

export async function installOrUninstallHermes(
  action: "install" | "uninstall",
  targetProvider: string,
  dryRun: boolean,
): Promise<InstallHostReport> {
  const pluginDir = path.dirname(targetProvider);
  const targetConfig = path.join(pluginDir, "arm_memory_config.json");
  const legacyFiles = ["arm_memory_provider.py", "arm_memory_config.json"].map(
    (name) => path.join(path.dirname(pluginDir), name),
  );
  if (
    action === "uninstall" &&
    ![targetProvider, targetConfig, ...legacyFiles].some(existsSync)
  ) {
    return {
      host: "hermes",
      status: "skipped",
      targetPath: targetProvider,
      detail: `No existing ${targetProvider} to uninstall`,
      warnings: [],
    };
  }
  if (action === "install") {
    const sourceProvider = path.join(
      resolvePackageDir("@windki/arm-hermes"),
      "python",
      "arm_memory_provider.py",
    );
    const cliEntrypoint = path.join(
      resolvePackageDir("@windki/arm-cli"),
      "dist",
      "bin.js",
    );
    if (!existsSync(sourceProvider))
      throw new Error(`Hermes Python provider missing: ${sourceProvider}`);
    if (!existsSync(cliEntrypoint))
      throw new Error(
        `Built @windki/arm-cli entrypoint missing: ${cliEntrypoint}`,
      );
    if (!dryRun) {
      await mkdir(pluginDir, { recursive: true });
      await copyFile(sourceProvider, targetProvider);
      await writeJsonFile(targetConfig, { cliEntrypoint });
    }
  } else if (!dryRun) {
    await rm(targetProvider, { force: true });
    await rm(targetConfig, { force: true });
    await rmdir(pluginDir).catch((cause: unknown) => {
      if (!hasErrorCode(cause, "ENOENT") && !hasErrorCode(cause, "ENOTEMPTY"))
        throw cause;
    });
  }
  if (!dryRun)
    await Promise.all(
      legacyFiles.map((filename) => rm(filename, { force: true })),
    );
  return {
    host: "hermes",
    status: dryRun ? "planned" : action === "install" ? "applied" : "removed",
    targetPath: targetProvider,
    detail: `${action}ed Hermes Python MemoryProvider at ${targetProvider}`,
    warnings:
      action === "install"
        ? [
            "Select memory.provider: arm-memory in Hermes config.yaml to activate ARM",
          ]
        : [],
  };
}
