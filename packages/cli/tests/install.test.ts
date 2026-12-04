import { existsSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseYamlRecord } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { type CommandExecution, runCli, runInstallCommand } from "@/index";

it("supports dry-run, idempotent install, user-config preservation and uninstall across all 5 hosts", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const envRoot = path.join(root, "fake-home");
  const dshHome = path.join(envRoot, ".dsh");
  const codexHome = path.join(envRoot, ".codex");
  const claudeHome = path.join(envRoot, ".claude");
  const openclawHome = path.join(envRoot, ".openclaw");
  const hermesHome = path.join(envRoot, ".hermes");
  const stateRoot = path.join(envRoot, ".arm");
  await mkdir(path.join(dshHome, "profiles", "desktop"), { recursive: true });
  await mkdir(codexHome, { recursive: true });
  await mkdir(claudeHome, { recursive: true });
  await mkdir(openclawHome, { recursive: true });
  await mkdir(hermesHome, { recursive: true });

  await writeFile(
    path.join(dshHome, "profiles", "desktop", "package.json"),
    JSON.stringify({
      name: "dsh-profile-desktop",
      private: true,
      dependencies: { dshmarket: "1.73.12" },
      dsh: { profile: { bundles: ["dshmarket"] } },
    }),
  );
  await writeFile(
    path.join(dshHome, "profiles", "desktop", "pnpm-workspace.yaml"),
    "packages:\n  - .\n\nnodeLinker: hoisted\nallowBuilds:\n  ssh2: true\n",
  );
  const userPatch = "# user patch\n- id: my-custom\n  disabled: true\n";
  await writeFile(
    path.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
    userPatch,
  );
  const existingCodexToml = 'notify = ["existing-tool", "turn-ended"]\n';
  await writeFile(path.join(codexHome, "config.toml"), existingCodexToml);
  await writeFile(
    path.join(codexHome, "hooks.json"),
    JSON.stringify({
      hooks: {
        UserPromptSubmit: [
          { hooks: [{ type: "command", command: "echo user-codex-hook" }] },
        ],
      },
    }),
  );
  await writeFile(
    path.join(claudeHome, "settings.json"),
    JSON.stringify({
      hooks: {
        Stop: [
          { hooks: [{ type: "command", command: "echo user-claude-stop" }] },
        ],
      },
    }),
  );
  await writeFile(
    path.join(openclawHome, "openclaw.json"),
    JSON.stringify({
      plugins: {
        load: { paths: ["/existing/openclaw-plugin"] },
        entries: { other: { enabled: true } },
      },
    }),
  );

  const commands: Array<{ command: string; args: readonly string[] }> = [];
  const runCommand = async (
    command: string,
    args: readonly string[],
  ): Promise<CommandExecution> => {
    commands.push({ command, args });
    if (command === "dsh")
      return { exitCode: 127, stdout: "", stderr: "not found" };
    if (args.includes("pack")) {
      const destIndex = args.indexOf("--pack-destination");
      const destDir = destIndex >= 0 ? args[destIndex + 1] : undefined;
      const cwdPkg = args.join(" ");
      if (destDir) {
        const name =
          commands.filter((item) => item.args.includes("pack")).length % 2 === 1
            ? "windki-arm-core-0.1.1.tgz"
            : "windki-arm-dsh-0.1.1.tgz";
        await writeFile(path.join(destDir, name), cwdPkg);
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };

  const installEnv = {
    homeDir: envRoot,
    stateRoot,
    dshHome,
    codexHome,
    claudeHome,
    openclawHome,
    hermesHome,
    runCommand,
  };

  try {
    const emptyHome = path.join(root, "clean-home");
    const emptyUninstall = await runInstallCommand({
      action: "uninstall",
      target: "all",
      scope: "user",
      workspaceRoot: root,
      env: {
        homeDir: emptyHome,
        stateRoot: path.join(emptyHome, ".arm"),
        dshHome: path.join(emptyHome, ".dsh"),
        codexHome: path.join(emptyHome, ".codex"),
        claudeHome: path.join(emptyHome, ".claude"),
        openclawHome: path.join(emptyHome, ".openclaw"),
        hermesHome: path.join(emptyHome, ".hermes"),
        runCommand,
      },
    });
    expect(emptyUninstall.needsConfig).toBe(false);
    expect(
      emptyUninstall.results.every((item) => item.status === "skipped"),
    ).toBe(true);
    expect(existsSync(path.join(emptyHome, ".codex"))).toBe(false);
    expect(existsSync(path.join(emptyHome, ".openclaw"))).toBe(false);

    const dryRun = await runInstallCommand({
      action: "install",
      target: "all",
      scope: "user",
      workspaceRoot: root,
      dryRun: true,
      env: installEnv,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.needsConfig).toBe(true);
    expect(dryRun.results.map((item) => item.host).sort()).toEqual([
      "claude",
      "codex",
      "dsh",
      "hermes",
      "openclaw",
    ]);
    expect(commands).toHaveLength(0);

    await runInstallCommand({
      action: "install",
      target: "all",
      scope: "user",
      workspaceRoot: root,
      env: installEnv,
    });
    await runInstallCommand({
      action: "install",
      target: "all",
      scope: "user",
      workspaceRoot: root,
      env: installEnv,
    });

    const codexHooks = JSON.parse(
      await readFile(path.join(codexHome, "hooks.json"), "utf8"),
    ) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    };
    expect(codexHooks.hooks.UserPromptSubmit).toHaveLength(2);
    expect(codexHooks.hooks.Stop).toHaveLength(1);
    expect(await readFile(path.join(codexHome, "config.toml"), "utf8")).toBe(
      existingCodexToml,
    );
    expect(commands.some((item) => item.command === "codex")).toBe(false);

    const claudeSettings = JSON.parse(
      await readFile(path.join(claudeHome, "settings.json"), "utf8"),
    ) as { hooks: Record<string, unknown[]> };
    expect(claudeSettings.hooks.UserPromptSubmit).toHaveLength(1);
    expect(claudeSettings.hooks.Stop).toHaveLength(2);

    const dshPkg = JSON.parse(
      await readFile(
        path.join(dshHome, "profiles", "desktop", "package.json"),
        "utf8",
      ),
    ) as {
      dsh: { profile: { bundles: string[] } };
      pnpm?: unknown;
    };
    expect(
      dshPkg.dsh.profile.bundles.filter((name) => name === "@windki/arm-dsh"),
    ).toHaveLength(1);
    expect(dshPkg.pnpm).toBeUndefined();
    const dshWorkspace = parseYamlRecord(
      await readFile(
        path.join(dshHome, "profiles", "desktop", "pnpm-workspace.yaml"),
        "utf8",
      ),
    );
    expect(dshWorkspace.nodeLinker).toBe("hoisted");
    expect(dshWorkspace.allowBuilds).toEqual({ ssh2: true });
    expect(
      (dshWorkspace.overrides as Record<string, string> | undefined)?.[
        "@windki/arm-core"
      ],
    ).toMatch(/^file:.*windki-arm-core-0\.1\.1\.tgz$/);
    expect(
      await readFile(
        path.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
        "utf8",
      ),
    ).toBe(userPatch);

    const openclawConfig = JSON.parse(
      await readFile(path.join(openclawHome, "openclaw.json"), "utf8"),
    ) as {
      plugins: {
        load: { paths: string[] };
        entries: Record<
          string,
          { enabled?: boolean; allowPromptInjection?: boolean }
        >;
      };
    };
    expect(openclawConfig.plugins.load.paths).toHaveLength(2);
    expect(openclawConfig.plugins.entries["arm-memory"]).toEqual({
      enabled: true,
      allowPromptInjection: true,
    });

    await expect(
      access(path.join(hermesHome, "plugins", "arm_memory_provider.py")),
    ).resolves.toBeUndefined();
    const hermesCfg = JSON.parse(
      await readFile(
        path.join(hermesHome, "plugins", "arm_memory_config.json"),
        "utf8",
      ),
    ) as { cliEntrypoint: string };
    expect(hermesCfg.cliEntrypoint).toContain("cli");

    const cliOut: string[] = [];
    await writeFile(
      path.join(stateRoot, "config.json"),
      JSON.stringify({ apiKey: "configured" }),
    );
    const code = await runCli(["install", "codex", "--scope=workspace"], {
      cwd: root,
      stateRoot,
      stdout: (line) => cliOut.push(line),
      installEnv,
    });
    expect(code).toBe(0);
    expect(JSON.parse(cliOut[0] ?? "{}")).toMatchObject({
      action: "install",
      scope: "workspace",
      needsConfig: false,
    });
    await expect(
      runCli(["ui", "--port="], { cwd: root, stateRoot }),
    ).rejects.toThrow();

    await runInstallCommand({
      action: "uninstall",
      target: "all",
      scope: "user",
      workspaceRoot: root,
      env: installEnv,
    });
    const cleanedCodex = JSON.parse(
      await readFile(path.join(codexHome, "hooks.json"), "utf8"),
    ) as {
      hooks: Record<string, Array<{ hooks: Array<{ command: string }> }>>;
    };
    expect(cleanedCodex.hooks.UserPromptSubmit).toHaveLength(1);
    expect(cleanedCodex.hooks.UserPromptSubmit?.[0]?.hooks[0]?.command).toBe(
      "echo user-codex-hook",
    );
    expect(cleanedCodex.hooks.Stop).toBeUndefined();

    const cleanedDsh = JSON.parse(
      await readFile(
        path.join(dshHome, "profiles", "desktop", "package.json"),
        "utf8",
      ),
    ) as { dsh: { profile: { bundles: string[] } }; pnpm?: unknown };
    expect(cleanedDsh.dsh.profile.bundles).toEqual(["dshmarket"]);
    expect(cleanedDsh.pnpm).toBeUndefined();
    const cleanedWorkspace = parseYamlRecord(
      await readFile(
        path.join(dshHome, "profiles", "desktop", "pnpm-workspace.yaml"),
        "utf8",
      ),
    );
    expect(cleanedWorkspace.packages).toEqual(["."]);
    expect(cleanedWorkspace.nodeLinker).toBe("hoisted");
    expect(cleanedWorkspace.allowBuilds).toEqual({ ssh2: true });
    expect(cleanedWorkspace.overrides).toBeUndefined();

    const cleanedOpenclaw = JSON.parse(
      await readFile(path.join(openclawHome, "openclaw.json"), "utf8"),
    ) as {
      plugins: { load: { paths: string[] }; entries: Record<string, unknown> };
    };
    expect(cleanedOpenclaw.plugins.load.paths).toEqual([
      "/existing/openclaw-plugin",
    ]);
    expect(cleanedOpenclaw.plugins.entries).toEqual({
      other: { enabled: true },
    });
    expect(
      existsSync(path.join(hermesHome, "plugins", "arm_memory_provider.py")),
    ).toBe(false);
    expect(
      existsSync(path.join(hermesHome, "plugins", "arm_memory_config.json")),
    ).toBe(false);
  } finally {
    await workspace.cleanup();
  }
});
