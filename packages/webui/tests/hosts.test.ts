import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { ArmWebUiServer } from "@windki/arm-webui";
import { expect, it } from "vitest";

it("inspects host registrations using only the configured home and workspace", async () => {
  const workspace = await createTempWorkspace();
  const homeDir = path.join(workspace.workspaceRoot, "home");
  const codexHome = path.join(homeDir, "custom-codex");
  const workspaceHooks = path.join(
    workspace.workspaceRoot,
    ".codex/hooks.json",
  );
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: path.join(workspace.workspaceRoot, "state"),
    port: 0,
    homeDir,
  });
  try {
    const url = new URL("/api/hosts", await server.start());
    const absent = await fetch(url);
    expect(absent.status).toBe(200);
    expect(await absent.json()).toMatchObject({
      hosts: Array.from({ length: 5 }, () => ({
        installed: false,
        detected: false,
      })),
    });
    expect(await readdir(workspace.workspaceRoot)).toEqual([]);

    const files = new Map([
      [
        path.join(homeDir, ".dsh/profiles/desktop/package.json"),
        JSON.stringify({ dsh: { profile: { bundles: ["@windki/arm-dsh"] } } }),
      ],
      [
        path.join(homeDir, ".codex/hooks.json"),
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [
                  { type: "command", command: "node unrelated/dist/hook.js" },
                ],
              },
            ],
          },
        }),
      ],
      [
        workspaceHooks,
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [
                  {
                    type: "command",
                    command: "node adapter-codex/dist/hook.js notify",
                  },
                ],
              },
            ],
          },
        }),
      ],
      [
        path.join(workspace.workspaceRoot, ".claude/settings.json"),
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [{ type: "command", command: "arm hook claude notify" }],
              },
            ],
          },
        }),
      ],
      [
        path.join(homeDir, ".openclaw/openclaw.json"),
        JSON.stringify({
          plugins: { entries: { "arm-memory": { enabled: true } } },
        }),
      ],
      [path.join(homeDir, ".hermes/plugins/arm-memory/__init__.py"), ""],
    ]);
    for (const [filename, content] of files) {
      await mkdir(path.dirname(filename), { recursive: true });
      await writeFile(filename, content);
    }
    const present = await fetch(url);
    expect(present.status).toBe(200);
    expect(await present.json()).toMatchObject({
      hosts: [
        {
          id: "dsh",
          detected: true,
          installed: true,
          installCommand: expect.stringContaining("--profile"),
        },
        {
          id: "codex",
          detected: true,
          installed: true,
          uninstallCommand: "arm uninstall codex --scope workspace",
        },
        {
          id: "claude",
          detected: true,
          installed: true,
          uninstallCommand: "arm uninstall claude --scope workspace",
        },
        { id: "openclaw", detected: true, installed: true },
        {
          id: "hermes",
          detected: true,
          installed: true,
          targetPath: path.join(
            homeDir,
            ".hermes/plugins/arm-memory/__init__.py",
          ),
        },
      ],
    });
    for (const [filename, content] of files)
      expect(await readFile(filename, "utf8")).toBe(content);

    await writeFile(workspaceHooks, "{}");
    const userOnly = await fetch(url);
    expect(await userOnly.json()).toMatchObject({
      hosts: expect.arrayContaining([
        {
          id: "codex",
          detected: true,
          installed: false,
          name: "Codex",
          targetPath: path.join(homeDir, ".codex/hooks.json"),
          installCommand: "arm install codex",
          uninstallCommand: "arm uninstall codex",
        },
      ]),
    });
    await writeFile(
      path.join(homeDir, ".openclaw/openclaw.json"),
      JSON.stringify({
        plugins: {
          load: { paths: ["/projects/arm-openclaw/unrelated-plugin"] },
        },
      }),
    );
    await writeFile(workspaceHooks, "{");
    const malformed = await fetch(url);
    expect(malformed.status).toBe(200);
    expect(await malformed.json()).toMatchObject({
      hosts: [
        { id: "dsh", installed: true },
        {
          id: "codex",
          installed: false,
          targetPath: workspaceHooks,
          note: expect.stringContaining("Invalid host configuration"),
        },
        { id: "claude", installed: true },
        { id: "openclaw", detected: true, installed: false },
        { id: "hermes", installed: true },
      ],
    });
  } finally {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await server.close();
    await workspace.cleanup();
  }
});
