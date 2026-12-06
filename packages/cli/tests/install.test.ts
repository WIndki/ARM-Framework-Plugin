import { existsSync } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseYamlRecord, resolveExecutable } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { resolvePackageDir, runCli, runInstallCommand } from "@/index";
import { defaultRunCommand } from "@/install/shared";

it("shows install progress before writing host configuration and reports what to do next", async () => {
  const workspace = await createTempWorkspace();
  const cwd = workspace.workspaceRoot;
  const filename = path.join(cwd, ".codex", "hooks.json");
  const stdout: string[] = [];
  const stderr: string[] = [];
  const options = {
    cwd,
    interactive: true,
    write: (line: string) => stdout.push(line),
    stderr: (line: string) => stderr.push(line),
    installEnv: {
      homeDir: path.join(cwd, "home"),
      stateRoot: path.join(cwd, "state"),
      env: {},
    },
  };
  try {
    expect(
      await runCli(["install", "codex", "--scope=workspace", "--no-ui"], {
        ...options,
        stderr: (line) => {
          expect(existsSync(filename)).toBe(false);
          stderr.push(line);
        },
      }),
    ).toBe(0);
    expect(stderr).toEqual(["[1/1] Installing ARM for Codex..."]);
    expect(stdout[0]).toContain("[OK] Installed");
    expect(stdout[0]).toContain(filename);
    expect(stdout[0]).toContain("  ! Codex requires user trust approval");
    expect(stdout[0]).toContain("Done: 1 applied, 0 skipped, 0 failed");
    expect(stdout[0]).toContain("Run arm ui to configure your API key");

    expect(await runCli(["install", "all", "--no-ui"], options)).toBe(0);
    expect(stdout.at(-1)).toContain("[-] Skipped");
    expect(stdout.at(-1)).toContain("Done: 0 applied, 5 skipped, 0 failed");
    const previousProgress = stderr.length;
    expect(
      await runCli(
        ["install", "codex", "--scope=workspace", "--dry-run", "--json"],
        options,
      ),
    ).toBe(0);
    expect(JSON.parse(stdout.at(-1) ?? "")).toMatchObject({
      dryRun: true,
      results: [{ status: "planned" }],
    });
    expect(stderr).toHaveLength(previousProgress);
  } finally {
    await workspace.cleanup();
  }
});

it("installs healthy hosts after a host fails and returns exit code 1", async () => {
  const workspace = await createTempWorkspace();
  const cwd = workspace.workspaceRoot;
  const corrupt = path.join(cwd, ".codex", "hooks.json");
  const healthy = path.join(cwd, ".claude", "settings.json");
  const stdout: string[] = [];
  const stderr: string[] = [];
  const options = {
    cwd,
    interactive: true,
    write: (line: string) => stdout.push(line),
    stderr: (line: string) => stderr.push(line),
    installEnv: {
      homeDir: path.join(cwd, "home"),
      stateRoot: path.join(cwd, "state"),
      env: {},
    },
  };
  try {
    await mkdir(path.dirname(corrupt));
    await writeFile(corrupt, "{");
    expect(await runCli(["install", "all", "--scope=workspace"], options)).toBe(
      1,
    );
    expect(stderr).toEqual([
      "[1/2] Installing ARM for Codex...",
      "[2/2] Installing ARM for Claude Code...",
    ]);
    expect(stdout[0]).toContain("[FAIL] Failed");
    expect(stdout[0]).toContain("[OK] Installed");
    expect(stdout[0]).toContain("Done: 1 applied, 0 skipped, 1 failed");
    expect(await readFile(corrupt, "utf8")).toBe("{");
    expect(JSON.parse(await readFile(healthy, "utf8"))).toHaveProperty(
      "hooks.Stop",
    );
    expect(
      await runCli(["install", "all", "--scope=workspace", "--json"], options),
    ).toBe(1);
    expect(JSON.parse(stdout.at(-1) ?? "")).toMatchObject({
      results: [
        {
          host: "codex",
          status: "failed",
          targetPath: corrupt,
          detail: expect.any(String),
          warnings: [],
        },
        { host: "claude", status: "applied", targetPath: healthy },
      ],
    });
    await expect(
      runInstallCommand({
        action: "install",
        target: "codex",
        scope: "workspace",
        workspaceRoot: cwd,
        env: options.installEnv,
      }),
    ).rejects.toThrow(SyntaxError);
  } finally {
    await workspace.cleanup();
  }
});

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
        load: { paths: ["/existing/openclaw-plugin", "/old/adapter-openclaw"] },
        entries: { other: { enabled: true } },
      },
    }),
  );

  const installEnv = {
    homeDir: envRoot,
    stateRoot,
    dshHome,
    codexHome,
    claudeHome,
    openclawHome,
    hermesHome,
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
      },
    });
    expect(emptyUninstall.needsConfig).toBe(false);
    expect(
      emptyUninstall.results.every((item) => item.status === "skipped"),
    ).toBe(true);
    expect(existsSync(path.join(emptyHome, ".codex"))).toBe(false);
    expect(existsSync(path.join(emptyHome, ".openclaw"))).toBe(false);
    await mkdir(emptyHome);
    await writeFile(path.join(emptyHome, ".claude"), "file");
    for (const dryRun of [true, false]) {
      const result = await runInstallCommand({
        action: "install",
        target: "all",
        workspaceRoot: root,
        dryRun,
        env: { homeDir: emptyHome },
      });
      expect(result.results).toHaveLength(5);
      expect(result.results).toEqual(
        Array(5).fill(
          expect.objectContaining({
            status: "skipped",
            detail: "Host directory not found",
          }),
        ),
      );
    }
    expect(existsSync(path.join(emptyHome, ".codex"))).toBe(false);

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

    for (let attempt = 0; attempt < 2; attempt++) {
      const installed = await runInstallCommand({
        action: "install",
        target: "all",
        scope: "user",
        workspaceRoot: root,
        env: installEnv,
      });
      expect(
        installed.results.filter(({ status }) => status === "failed"),
      ).toEqual([]);
    }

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
    const readCoreTarball = async (profile: string) => {
      const directory = path.join(dshHome, "profiles", profile);
      const yaml = parseYamlRecord(
        await readFile(path.join(directory, "pnpm-workspace.yaml"), "utf8"),
      );
      const spec = (yaml.overrides as Record<string, string>)[
        "@windki/arm-core"
      ];
      if (!spec?.startsWith("file:"))
        throw new Error("Missing core tarball override");
      return path.resolve(directory, spec.slice(5));
    };
    const desktopTarball = await readCoreTarball("desktop");
    const desktopBytes = await readFile(desktopTarball);
    const webOutput: string[] = [];
    const webCommands: { args: readonly string[]; cwd: string | undefined }[] =
      [];
    await runCli(["install", "dsh", "--profile", " web ", "--no-ui"], {
      cwd: root,
      installEnv: {
        ...installEnv,
        runCommand: (command, args, cwd) => {
          if (command === "dsh") webCommands.push({ args, cwd });
          return defaultRunCommand(command, args, cwd, {
            ...process.env,
            DSH_HOME: dshHome,
          });
        },
      },
      stdout: (line) => webOutput.push(line),
    });
    const webManifest = path.join(dshHome, "profiles", "web", "package.json");
    expect(JSON.parse(webOutput[0] ?? "{}")).toMatchObject({
      results: [{ targetPath: webManifest, status: "applied" }],
    });
    expect(webCommands).toEqual([
      {
        args: [
          "plugin",
          "--profile",
          "web",
          "add",
          expect.stringMatching(/\.tgz$/u),
        ],
        cwd: path.dirname(webManifest),
      },
    ]);
    expect(JSON.parse(await readFile(webManifest, "utf8"))).toMatchObject({
      dependencies: { "@windki/arm-dsh": expect.stringMatching(/^file:/u) },
    });
    expect(existsSync(path.join(dshHome, "profiles", " web"))).toBe(false);
    expect(await readCoreTarball("web")).not.toBe(desktopTarball);
    expect(await readCoreTarball("desktop")).toBe(desktopTarball);
    expect(await readFile(desktopTarball)).toEqual(desktopBytes);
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
          { enabled?: boolean; hooks?: { allowConversationAccess?: boolean } }
        >;
      };
    };
    expect(openclawConfig.plugins.load.paths).toEqual([
      "/existing/openclaw-plugin",
      resolvePackageDir("@windki/arm-openclaw"),
    ]);
    expect(openclawConfig.plugins.entries["arm-memory"]).toEqual({
      enabled: true,
      hooks: { allowConversationAccess: true },
    });

    await expect(
      access(path.join(hermesHome, "plugins", "arm-memory", "__init__.py")),
    ).resolves.toBeUndefined();
    const hermesCfg = JSON.parse(
      await readFile(
        path.join(
          hermesHome,
          "plugins",
          "arm-memory",
          "arm_memory_config.json",
        ),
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
      installEnv: {
        ...installEnv,
        stateRoot: path.join(root, "other-state"),
        env: {},
      },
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

    const uninstalled = await runInstallCommand({
      action: "uninstall",
      target: "all",
      scope: "user",
      workspaceRoot: root,
      env: installEnv,
    });
    expect(uninstalled.results).toContainEqual(
      expect.objectContaining({
        host: "codex",
        status: "removed",
        warnings: [],
      }),
    );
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
      existsSync(path.join(hermesHome, "plugins", "arm-memory", "__init__.py")),
    ).toBe(false);
    expect(
      existsSync(
        path.join(
          hermesHome,
          "plugins",
          "arm-memory",
          "arm_memory_config.json",
        ),
      ),
    ).toBe(false);
  } finally {
    await workspace.cleanup();
  }
}, 180_000);

it("preserves byte-for-byte host configurations when there are no ARM entries", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const files = {
    "codex/hooks.json": '{"hooks":{"Stop":[{"matcher":"custom","hooks":[]}]}}',
    "claude/settings.json":
      '{"hooks":{"PostToolUse":[{"hooks":[{"command":"echo keep"}]}]}}',
    "openclaw/openclaw.json":
      '{"plugins":{"load":{"paths":["custom"]},"entries":{"custom":{}}}}',
    "dsh/profiles/web/package.json":
      '{"private":true,"dsh":{"profile":{"bundles":["custom"]}}}',
    "dsh/profiles/web/pnpm-workspace.yaml": "packages: ['.']\n",
  };
  const env = {
    codexHome: path.join(root, "codex"),
    claudeHome: path.join(root, "claude"),
    openclawHome: path.join(root, "openclaw"),
    dshHome: path.join(root, "dsh"),
    hermesHome: path.join(root, "hermes"),
    stateRoot: path.join(root, "arm-state"),
  };
  try {
    for (const [filename, content] of Object.entries(files)) {
      const target = path.join(root, filename);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }
    const result = await runInstallCommand({
      action: "uninstall",
      target: "all",
      workspaceRoot: root,
      env,
    });
    expect(result.results).toHaveLength(4);
    expect(result.results.map(({ status }) => status)).toEqual(
      Array(4).fill("skipped"),
    );
    for (const [filename, content] of Object.entries(files))
      expect(await readFile(path.join(root, filename), "utf8")).toBe(content);
    await expect(
      runInstallCommand({
        action: "install",
        target: "dsh",
        scope: "workspace",
        workspaceRoot: root,
        env,
      }),
    ).rejects.toThrow("Workspace installation is unsupported for dsh");
  } finally {
    await workspace.cleanup();
  }
});

it("removes an ARM core override while preserving the DSH workspace manifest", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const profile = path.join(root, "profiles", "web");
  const manifest = path.join(profile, "package.json");
  const yaml = path.join(profile, "pnpm-workspace.yaml");
  const packageJson = '{"name":"profile","private":true}';
  try {
    await mkdir(profile, { recursive: true });
    await writeFile(manifest, packageJson);
    for (const packages of [".", "plugins/*"]) {
      await writeFile(
        yaml,
        `packages: ['${packages}']\noverrides:\n  '@windki/arm-core': 'file:arm-core'\n`,
      );
      const result = await runInstallCommand({
        action: "uninstall",
        target: "dsh",
        workspaceRoot: root,
        env: { dshHome: root },
      });
      expect(result.results[0]?.status).toBe("removed");
      expect(await readFile(manifest, "utf8")).toBe(packageJson);
      expect(parseYamlRecord(await readFile(yaml, "utf8"))).toEqual({
        packages: [packages],
      });
    }
    const custom =
      "packages: ['.']\noverrides:\n  '@windki/arm-core': 'file:custom-core.tgz'\n";
    await writeFile(yaml, custom);
    const result = await runInstallCommand({
      action: "uninstall",
      target: "dsh",
      workspaceRoot: root,
      env: { dshHome: root },
    });
    expect(result.results[0]?.status).toBe("skipped");
    expect(await readFile(yaml, "utf8")).toBe(custom);
  } finally {
    await workspace.cleanup();
  }
});

it("migrates Hermes flat files and preserves the user's provider selection", async () => {
  const workspace = await createTempWorkspace();
  const hermesHome = path.join(workspace.workspaceRoot, "hermes");
  const plugins = path.join(hermesHome, "plugins");
  const plugin = path.join(plugins, "arm-memory");
  const legacy = ["arm_memory_config.json", "arm_memory_provider.py"].map(
    (name) => path.join(plugins, name),
  );
  const config = path.join(hermesHome, "config.yaml");
  const yaml = "memory:\n  provider: builtin\n";
  const options = {
    target: "hermes",
    workspaceRoot: workspace.workspaceRoot,
    env: { hermesHome },
  } as const;
  try {
    await mkdir(plugins, { recursive: true });
    await writeFile(config, yaml);
    await Promise.all(legacy.map((filename) => writeFile(filename, "legacy")));
    const plan = await runInstallCommand({
      ...options,
      action: "install",
      dryRun: true,
    });
    expect(plan.results[0]).toMatchObject({
      status: "planned",
      targetPath: path.join(plugin, "__init__.py"),
      warnings: [
        "Select memory.provider: arm-memory in Hermes config.yaml to activate ARM",
      ],
    });
    expect(legacy.every(existsSync)).toBe(true);
    expect(existsSync(plugin)).toBe(false);
    await runInstallCommand({ ...options, action: "install" });
    expect(legacy.some(existsSync)).toBe(false);
    expect(await readFile(config, "utf8")).toBe(yaml);
    await runInstallCommand({ ...options, action: "uninstall" });
    expect(existsSync(plugin)).toBe(false);
    await Promise.all(legacy.map((filename) => writeFile(filename, "legacy")));
    const removed = await runInstallCommand({
      ...options,
      action: "uninstall",
    });
    expect(removed.results[0]?.status).toBe("removed");
    expect(legacy.some(existsSync)).toBe(false);
    expect(await readFile(config, "utf8")).toBe(yaml);
  } finally {
    await workspace.cleanup();
  }
});

it("ignores directories on PATH when resolving executables", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const filename = process.platform === "win32" ? "dsh.cmd" : "dsh";
  const bin = path.join(root, "bin with spaces");
  const executable = path.join(bin, filename);
  try {
    await mkdir(path.join(root, filename));
    await mkdir(bin);
    await writeFile(executable, "", { mode: 0o755 });
    expect(
      resolveExecutable("dsh", {
        PATH: [root, bin].join(path.delimiter),
        PATHEXT: ".cmd",
      }),
    ).toBe(executable);
    expect(resolveExecutable("dsh", { PATH: root, PATHEXT: ".cmd" })).toBe(
      "dsh",
    );
  } finally {
    await workspace.cleanup();
  }
});

it("updates OpenClaw ARM paths and preserves unrelated plugins during install and uninstall", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const config = path.join(root, "openclaw.json");
  const unrelated = "/projects/arm-openclaw/unrelated-plugin";
  const options = {
    target: "openclaw",
    workspaceRoot: root,
    env: { openclawHome: root },
  } as const;
  try {
    await writeFile(
      config,
      JSON.stringify({
        plugins: {
          load: {
            paths: ["C:\\Host Plugins\\@Windki\\ARM-OPENCLAW\\", unrelated],
            custom: true,
          },
          entries: { "arm-memory": { enabled: true }, other: {} },
          installs: { "@windki/arm-openclaw": {}, "arm-memory": {}, other: {} },
        },
      }),
    );
    const installed = await runInstallCommand({
      ...options,
      action: "install",
    });
    expect(installed.results[0]?.status).toBe("applied");
    expect(JSON.parse(await readFile(config, "utf8"))).toMatchObject({
      plugins: {
        load: {
          paths: [unrelated, resolvePackageDir("@windki/arm-openclaw")],
          custom: true,
        },
      },
    });
    const result = await runInstallCommand({
      ...options,
      action: "uninstall",
    });
    expect(result.results[0]?.status).toBe("removed");
    expect(JSON.parse(await readFile(config, "utf8"))).toEqual({
      plugins: {
        load: { paths: [unrelated], custom: true },
        entries: { other: {} },
        installs: { other: {} },
      },
    });
  } finally {
    await workspace.cleanup();
  }
});

it("uninstalls Claude marketplace entries and preserves unrelated plugins", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const filename = path.join(root, "settings.json");
  try {
    await writeFile(
      filename,
      JSON.stringify({
        enabledPlugins: {
          "arm-memory@marketplace": true,
          "@windki/arm-claude": false,
          "other@marketplace": true,
        },
      }),
    );
    const result = await runInstallCommand({
      action: "uninstall",
      target: "claude",
      workspaceRoot: root,
      env: { claudeHome: root },
    });
    expect(result.results[0]?.status).toBe("removed");
    expect(JSON.parse(await readFile(filename, "utf8"))).toEqual({
      enabledPlugins: { "other@marketplace": true },
    });
  } finally {
    await workspace.cleanup();
  }
});

it("reads ARM_STATE_DIR from the supplied install environment", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const stateRoot = path.join(root, "arm-state");
  try {
    await mkdir(stateRoot);
    await writeFile(
      path.join(stateRoot, "config.json"),
      '{"apiKey":"configured"}',
    );
    const result = await runInstallCommand({
      action: "install",
      target: "claude",
      dryRun: true,
      workspaceRoot: root,
      env: { claudeHome: root, env: { ARM_STATE_DIR: stateRoot } },
    });
    expect(result.needsConfig).toBe(false);
    await writeFile(
      path.join(stateRoot, "config.json"),
      '{"apiKeyEnv":"ARM_INSTALL_TEST_KEY"}',
    );
    const withEnvironmentKey = await runInstallCommand({
      action: "install",
      target: "claude",
      dryRun: true,
      workspaceRoot: root,
      env: {
        claudeHome: root,
        env: { ARM_STATE_DIR: stateRoot, ARM_INSTALL_TEST_KEY: "configured" },
      },
    });
    expect(withEnvironmentKey.needsConfig).toBe(false);
  } finally {
    await workspace.cleanup();
  }
});

it("preserves the DSH bundle and core override when the installed launcher fails", async () => {
  const workspace = await createTempWorkspace();
  const root = workspace.workspaceRoot;
  const profile = path.join(root, "profiles", "web");
  const filename = path.join(profile, "package.json");
  const workspaceYaml = path.join(profile, "pnpm-workspace.yaml");
  const binDir = path.join(root, "bin");
  const windows = process.platform === "win32";
  const launcher = path.join(binDir, windows ? "dsh.exe" : "dsh");
  const manifest = JSON.stringify({
    devDependencies: { "@windki/arm-dsh": "0.1.1" },
    dsh: { profile: { bundles: ["@windki/arm-dsh", "other"] } },
  });
  const yaml = "overrides:\n  '@windki/arm-core': 'file:core.tgz'\n";
  try {
    await mkdir(profile, { recursive: true });
    await mkdir(binDir);
    await writeFile(filename, manifest);
    await writeFile(workspaceYaml, yaml);
    // 可执行文件损坏时，通过操作系统启动命令会返回真实错误。
    await writeFile(launcher, "(", { mode: 0o755 });
    await expect(
      runInstallCommand({
        action: "uninstall",
        target: "dsh",
        workspaceRoot: root,
        env: {
          dshHome: root,
          env: { ...process.env, PATH: binDir, PATHEXT: ".EXE" },
        },
      }),
    ).rejects.toThrow(/dsh plugin remove failed \([1-9]\d*\)/u);
    expect(await readFile(filename, "utf8")).toBe(manifest);
    expect(await readFile(workspaceYaml, "utf8")).toBe(yaml);
  } finally {
    await workspace.cleanup();
  }
});
