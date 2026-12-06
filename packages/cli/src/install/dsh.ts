import { statSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  asRecord,
  hasHostPackage,
  isContained,
  normalizedPath,
  parseYamlRecord,
  readDshArmDependencies,
  readDshProfileBundles,
  readOptionalText,
  resolveExecutable,
  stringifyYamlRecord,
  writeTextAtomic,
} from "@windki/arm-core";
import { z } from "zod";
import {
  type InstallHostReport,
  parseJsonRecord,
  type RunCommand,
  resolvePackageDir,
  writeJsonFile,
} from "./shared";

type CommandContext = { runCommand: RunCommand; envSource: NodeJS.ProcessEnv };
const corePackage = "@windki/arm-core";
const dshPackage = "@windki/arm-dsh";

function resolvePnpmInvocation(envSource: NodeJS.ProcessEnv): {
  command: string;
  prefixArgs: string[];
} {
  const configured = envSource.DSH_PNPM_BIN;
  if (configured && statSync(configured, { throwIfNoEntry: false })?.isFile()) {
    return /\.(c?js)$/u.test(configured)
      ? { command: process.execPath, prefixArgs: [configured] }
      : { command: configured, prefixArgs: [] };
  }
  return { command: resolveExecutable("pnpm", envSource), prefixArgs: [] };
}

function toPnpmFileSpec(fromDir: string, targetPath: string): string {
  const relative = path.relative(fromDir, targetPath);
  const spec = relative && !path.isAbsolute(relative) ? relative : targetPath;
  return `file:${spec.replaceAll("\\", "/")}`;
}

function isArmCoreOverride(
  value: unknown,
  directory: string,
  stateRoot: string,
): boolean {
  if (typeof value !== "string" || !value.startsWith("file:")) return false;
  const target = path.resolve(directory, value.slice("file:".length));
  return (
    normalizedPath(target) === normalizedPath(resolvePackageDir(corePackage)) ||
    path.basename(target) === "arm-core" ||
    (isContained(path.resolve(stateRoot, "tarballs"), target) &&
      /^windki-arm-core-.+\.tgz$/u.test(path.basename(target)))
  );
}

async function updatePnpmWorkspaceCoreOverride(
  filename: string,
  raw: string | undefined,
  fileSpec: string | undefined,
  stateRoot: string,
): Promise<void> {
  const doc = raw === undefined ? {} : { ...parseYamlRecord(raw) };
  const overrides = { ...asRecord(doc.overrides) };
  const hasArmOverride = isArmCoreOverride(
    overrides[corePackage],
    path.dirname(filename),
    stateRoot,
  );
  if (fileSpec !== undefined) {
    if (Object.hasOwn(overrides, corePackage) && !hasArmOverride) return;
    if (raw === undefined) doc.packages = ["."];
    doc.overrides = { ...overrides, [corePackage]: fileSpec };
  } else {
    if (!hasArmOverride) return;
    delete overrides[corePackage];
    if (Object.keys(overrides).length) doc.overrides = overrides;
    else delete doc.overrides;
  }
  await writeTextAtomic(filename, stringifyYamlRecord(doc));
}

async function updateDshProfileBundle(
  filename: string,
  install: boolean,
): Promise<void> {
  const data = parseJsonRecord(await readOptionalText(filename), filename);
  const dsh = { ...asRecord(data.dsh) };
  const profile = { ...asRecord(dsh.profile) };
  const bundles = Array.isArray(profile.bundles) ? profile.bundles : [];
  if (install && bundles.includes(dshPackage)) return;
  const remaining = install
    ? [...bundles, dshPackage]
    : bundles.filter(
        (item) => typeof item !== "string" || !hasHostPackage(item, "dsh"),
      );
  if (remaining.length === bundles.length) return;
  await writeJsonFile(filename, {
    ...data,
    dsh: { ...dsh, profile: { ...profile, bundles: remaining } },
  });
}

async function packMonorepoDshTarballs(
  dshDir: string,
  packDir: string,
  { runCommand, envSource }: CommandContext,
): Promise<[string, string]> {
  const { command, prefixArgs } = resolvePnpmInvocation(envSource);
  for (const [name, directory] of [
    [corePackage, resolvePackageDir(corePackage)],
    [dshPackage, dshDir],
  ] as const) {
    const result = await runCommand(
      command,
      [...prefixArgs, "pack", "--pack-destination", packDir],
      directory,
    );
    if (result.exitCode !== 0)
      throw new Error(
        `pnpm pack ${name} failed (${result.exitCode}): ${result.stderr || result.stdout}`,
      );
  }
  const files = await readdir(packDir);
  const core = files.find(
    (name) => name.startsWith("windki-arm-core-") && name.endsWith(".tgz"),
  );
  const dsh = files.find(
    (name) => name.startsWith("windki-arm-dsh-") && name.endsWith(".tgz"),
  );
  if (!core || !dsh) throw new Error(`Packed tarballs missing in ${packDir}`);
  return [path.join(packDir, core), path.join(packDir, dsh)];
}

function dshDependencies(data: Record<string, unknown>): string[] {
  const dependencies = readDshArmDependencies(data);
  const hasCore = [
    data.dependencies,
    data.devDependencies,
    data.optionalDependencies,
  ].some((section) => Object.hasOwn(asRecord(section) ?? {}, corePackage));
  return hasCore ? [...dependencies, corePackage] : dependencies;
}

async function removeDshDependencies(
  filename: string,
  profile: string,
  installed: readonly string[],
  { runCommand, envSource }: CommandContext,
): Promise<void> {
  if (!installed.length) return;
  const directory = path.dirname(filename);
  let remaining = [...installed];
  if (installed.includes(dshPackage)) {
    const result = await runCommand(
      "dsh",
      ["plugin", "--profile", profile, "remove", dshPackage],
      directory,
    );
    if (result.exitCode !== 0 && result.exitCode !== 127)
      throw new Error(
        `dsh plugin remove failed (${result.exitCode}): ${(result.stderr || result.stdout).trim()}`,
      );
    const current = dshDependencies(
      parseJsonRecord(await readOptionalText(filename), filename),
    );
    remaining = remaining.filter((name) => current.includes(name));
  }
  if (!remaining.length) return;
  const { command, prefixArgs } = resolvePnpmInvocation(envSource);
  const result = await runCommand(
    command,
    [
      ...prefixArgs,
      "--dir",
      directory,
      "remove",
      "--lockfile=false",
      ...remaining,
    ],
    directory,
  );
  if (result.exitCode !== 0)
    throw new Error(
      `pnpm remove failed (${result.exitCode}): ${(result.stderr || result.stdout).trim()}`,
    );
}

async function installDsh(
  filename: string,
  workspaceYaml: string,
  previousPackage: string | undefined,
  previousWorkspace: string | undefined,
  stateRoot: string,
  profile: string,
  commands: CommandContext,
) {
  const directory = path.dirname(filename);
  const dshDir = resolvePackageDir(dshPackage);
  const manifestPath = path.join(dshDir, "package.json");
  const manifest = parseJsonRecord(
    await readFile(manifestPath, "utf8"),
    manifestPath,
  );
  const dependencies = z
    .record(z.string(), z.string())
    .parse(manifest.dependencies ?? {});
  const isMonorepoLocal = Object.values(dependencies).some(
    (spec) => spec.startsWith("workspace:") || spec.startsWith("catalog:"),
  );
  let packDir: string | undefined;
  let modified = false;
  try {
    let target = dshDir;
    let fileSpec: string | undefined;
    if (isMonorepoLocal) {
      const tarballs = path.join(stateRoot, "tarballs");
      await mkdir(tarballs, { recursive: true });
      // 每次安装使用独立目录，保证其它 profile 引用的 tarball 仍然可用。
      packDir = await mkdtemp(path.join(tarballs, "dsh-"));
      const [core, dsh] = await packMonorepoDshTarballs(
        dshDir,
        packDir,
        commands,
      );
      fileSpec = toPnpmFileSpec(directory, core);
      target = dsh;
    }
    modified = true;
    if (previousPackage === undefined) {
      await writeJsonFile(filename, {
        name: `dsh-profile-${profile}`,
        private: true,
        dependencies: {},
        dsh: { profile: { bundles: [] } },
      });
    }
    await updatePnpmWorkspaceCoreOverride(
      workspaceYaml,
      previousWorkspace,
      fileSpec,
      stateRoot,
    );
    const { runCommand, envSource } = commands;
    const added = await runCommand(
      "dsh",
      ["plugin", "--profile", profile, "add", target],
      directory,
    );
    if (added.exitCode === 127) {
      const { command, prefixArgs } = resolvePnpmInvocation(envSource);
      const result = await runCommand(
        command,
        [...prefixArgs, "--dir", directory, "add", "--lockfile=false", target],
        directory,
      );
      if (result.exitCode !== 0)
        throw new Error(
          `DSH plugin install failed (${result.exitCode}): ${result.stderr || result.stdout}`,
        );
    } else if (added.exitCode !== 0) {
      throw new Error(
        `dsh plugin add failed (${added.exitCode}): ${added.stderr || added.stdout}`,
      );
    }
    await updateDshProfileBundle(filename, true);
  } catch (error) {
    if (modified) {
      if (previousPackage === undefined) await rm(filename, { force: true });
      else await writeTextAtomic(filename, previousPackage);
      if (previousWorkspace === undefined)
        await rm(workspaceYaml, { force: true });
      else await writeTextAtomic(workspaceYaml, previousWorkspace);
    }
    if (packDir !== undefined)
      await rm(packDir, { recursive: true, force: true });
    throw error;
  }
}

export async function installOrUninstallDsh(
  action: "install" | "uninstall",
  filename: string,
  stateRoot: string,
  profile: string | undefined,
  dryRun: boolean,
  commands: CommandContext,
): Promise<InstallHostReport> {
  const selectedProfile = z.string().trim().min(1).parse(profile);
  const workspaceYaml = path.join(
    path.dirname(filename),
    "pnpm-workspace.yaml",
  );
  const [previousPackage, previousWorkspace] = await Promise.all([
    readOptionalText(filename),
    readOptionalText(workspaceYaml),
  ]);
  const manifest = parseJsonRecord(previousPackage, filename);
  const installed = dshDependencies(manifest);
  const hasBundle = readDshProfileBundles(manifest).some((bundle) =>
    hasHostPackage(bundle, "dsh"),
  );
  const hasOverride =
    previousWorkspace !== undefined &&
    isArmCoreOverride(
      asRecord(parseYamlRecord(previousWorkspace).overrides)?.[corePackage],
      path.dirname(workspaceYaml),
      stateRoot,
    );
  if (
    action === "uninstall" &&
    !hasBundle &&
    !hasOverride &&
    !installed.length
  ) {
    return {
      host: "dsh",
      status: "skipped",
      targetPath: filename,
      detail: `No ARM entries in DSH profile '${selectedProfile}'`,
      warnings: [],
    };
  }
  if (!dryRun) {
    if (action === "install") {
      await installDsh(
        filename,
        workspaceYaml,
        previousPackage,
        previousWorkspace,
        stateRoot,
        selectedProfile,
        commands,
      );
    } else {
      await removeDshDependencies(
        filename,
        selectedProfile,
        installed,
        commands,
      );
      if (hasBundle) await updateDshProfileBundle(filename, false);
      await updatePnpmWorkspaceCoreOverride(
        workspaceYaml,
        await readOptionalText(workspaceYaml),
        undefined,
        stateRoot,
      );
    }
  }
  return {
    host: "dsh",
    status: dryRun ? "planned" : action === "install" ? "applied" : "removed",
    targetPath:
      previousPackage === undefined && action === "uninstall"
        ? workspaceYaml
        : filename,
    detail: `${action}ed @windki/arm-dsh in DSH profile '${selectedProfile}'`,
    warnings: [
      "Restart DSH NEXT or reload the profile to activate the change.",
    ],
  };
}
