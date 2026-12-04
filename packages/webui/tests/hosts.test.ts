import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { ArmWebUiServer } from "@windki/arm-webui";
import { expect, it } from "vitest";

it("inspects host registrations using only the configured home and workspace", async () => {
  const workspace = await createTempWorkspace();
  const homeDir = path.join(workspace.workspaceRoot, "home");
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
        JSON.stringify({ dependencies: { "@windki/arm-dsh": "0.1.1" } }),
      ],
      [
        path.join(homeDir, ".codex/hooks.json"),
        JSON.stringify({
          hooks: {
            Stop: [
              {
                hooks: [{ type: "command", command: "arm hook codex notify" }],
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
      [path.join(homeDir, ".hermes/plugins/arm_memory_provider.py"), ""],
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
        { id: "codex", detected: true, installed: true },
        {
          id: "claude",
          detected: true,
          installed: true,
          uninstallCommand: "arm uninstall claude --scope workspace",
        },
        { id: "openclaw", detected: true, installed: true },
        { id: "hermes", detected: true, installed: true },
      ],
    });
    for (const [filename, content] of files)
      expect(await readFile(filename, "utf8")).toBe(content);
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});
