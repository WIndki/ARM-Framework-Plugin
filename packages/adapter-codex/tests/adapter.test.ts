import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { ArmDaemonClient, JsonlTrajectoryReader } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { buildCodexNotifyPayload, CodexHookInputSchema } from "@/hooks";
import { CodexJsonlNormalizer } from "@/normalizer";
import { CodexRolloutResolver } from "@/reader";

it("normalizes real response items, images and tool outputs", () => {
  const imageData =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=";
  expect(
    CodexJsonlNormalizer({ role: "developer", content: "policy" }, 1),
  ).toMatchObject({ role: "system" });
  expect(
    CodexJsonlNormalizer(
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "hello" }],
        },
      },
      1,
    ),
  ).toMatchObject({ role: "user" });
  expect(
    CodexJsonlNormalizer(
      {
        type: "response_item",
        payload: {
          type: "function_call_output",
          output: "done",
          content: [{ type: "output_text", text: "done" }],
        },
      },
      2,
    ),
  ).toMatchObject({
    role: "tool",
    parts: [{ type: "tool_result", output: "done" }],
  });
  expect(
    CodexJsonlNormalizer(
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [
            {
              type: "input_image",
              image_url: `data:image/png;base64,${imageData}`,
            },
          ],
        },
      },
      3,
    ),
  ).toEqual({
    role: "assistant",
    parts: [{ type: "image_base64", mimeType: "image/png", data: imageData }],
  });
  expect(
    CodexJsonlNormalizer(
      { type: "custom_tool_call", name: "grep", input: { pattern: "x" } },
      4,
    ),
  ).toMatchObject({
    role: "assistant",
    parts: [{ type: "tool_call", input: '{"pattern":"x"}' }],
  });
  expect(
    CodexJsonlNormalizer(
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [
            { type: "input_image", image_url: "https://example.invalid/a.png" },
          ],
        },
      },
      5,
    ),
  ).toMatchObject({
    parts: [{ type: "image_path", path: "https://example.invalid/a.png" }],
  });
});

it("resolves the newest available rollout after a transcript moves", async () => {
  const workspace = await createTempWorkspace();
  const codexHome = path.join(workspace.workspaceRoot, ".codex");
  const directory = path.join(codexHome, "sessions", "2026", "12", "04");
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, "rollout-a-s1.jsonl");
  await writeFile(
    filename,
    `${JSON.stringify({ role: "user", text: "hello" })}\n`,
  );
  const resolver = new CodexRolloutResolver({ codexHome });
  expect(await resolver.resolve("s1")).toBe(filename);
  const moved = path.join(directory, "rollout-b-s1.jsonl");
  await rename(filename, moved);
  expect(await resolver.resolve("s1")).toBe(moved);
  const reader = new JsonlTrajectoryReader(
    "codex",
    moved,
    CodexJsonlNormalizer,
  );
  expect((await reader.readSince(0)).entries).toHaveLength(1);
  await workspace.cleanup();
});

it("resolves the rollout when filename and transcript_path are absent or blank", async () => {
  const workspace = await createTempWorkspace();
  const codexHome = path.join(workspace.workspaceRoot, ".codex");
  const directory = path.join(codexHome, "sessions", "2026", "12", "04");
  const rolloutPath = path.join(directory, "rollout-a-null-path-session.jsonl");
  await mkdir(directory, { recursive: true });
  await writeFile(
    rolloutPath,
    `${JSON.stringify({ role: "user", text: "hello" })}\n`,
  );
  const parsed = CodexHookInputSchema.parse({
    session_id: "null-path-session",
    cwd: workspace.workspaceRoot,
    transcript_path: null,
    hook_event_name: "Stop",
  });
  expect(parsed.transcript_path).toBeNull();
  const previousCodexHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = codexHome;
  try {
    const payload = await buildCodexNotifyPayload(parsed);
    expect(payload.filename).toBe(rolloutPath);
    expect(payload.workspaceRoot).toBe(workspace.workspaceRoot);
    await expect(
      buildCodexNotifyPayload(
        CodexHookInputSchema.parse({
          ...parsed,
          filename: "  ",
          transcript_path: "",
        }),
      ),
    ).resolves.toMatchObject({ filename: rolloutPath });
  } finally {
    if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previousCodexHome;
    await workspace.cleanup();
  }
});

it("runs the built Codex hooks as real child processes against ArmDaemon", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const codexHome = path.join(workspace.workspaceRoot, ".codex");
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "04");
  const rolloutPath = path.join(rolloutDir, "rollout-a-codex-session.jsonl");
  const hook = path.resolve(import.meta.dirname, "../dist/hook.js");
  const cli = path.resolve(import.meta.dirname, "../../cli/dist/bin.js");
  const configPath = path.join(workspace.workspaceRoot, ".arm", "config.json");
  const client = new ArmDaemonClient({ stateRoot, entrypoint: cli });
  await mkdir(path.dirname(configPath), { recursive: true });
  await mkdir(rolloutDir, { recursive: true });
  await writeFile(configPath, JSON.stringify({ enabled: false }));
  await writeFile(rolloutPath, `${JSON.stringify({ type: "session_meta" })}\n`);
  async function runHook(
    event: string,
    argvPayload?: string,
    extraPayload: Record<string, unknown> = {},
  ) {
    const child = spawn(
      process.execPath,
      argvPayload === undefined ? [hook, event] : [hook, event, argvPayload],
      {
        cwd: process.cwd(),
        windowsHide: true,
        env: {
          ...process.env,
          ARM_STATE_DIR: stateRoot,
          ARM_CLI_ENTRYPOINT:
            event === "pull"
              ? cli
              : path.join(workspace.workspaceRoot, "missing-bin.js"),
          CODEX_HOME: codexHome,
        },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    if (argvPayload === undefined) {
      child.stdin.end(
        JSON.stringify({
          session_id: "codex-session",
          cwd: workspace.workspaceRoot,
          filename: "",
          transcript_path: "",
          hook_event_name: event,
          ...extraPayload,
        }),
      );
    } else {
      child.stdin.end();
    }
    const [code] = await once(child, "close");
    expect(code, Buffer.concat(stderr).toString("utf8")).toBe(0);
    return Buffer.concat(stdout).toString("utf8");
  }
  try {
    expect(await runHook("pull")).toBe("");
    expect(
      await runHook("pull", undefined, {
        transcript_path: null,
        prompt: "x".repeat(80_000),
      }),
    ).toBe("");
    expect(
      await runHook(
        "notify",
        JSON.stringify({
          "thread-id": "codex-session",
          cwd: workspace.workspaceRoot,
          filename: rolloutPath,
        }),
      ),
    ).toBe("");
    expect(await runHook("drain")).toBe("");
    expect(await client.status()).toMatchObject({ pid: expect.any(Number) });
    const pluginManifest = JSON.parse(
      await readFile(
        path.resolve(import.meta.dirname, "../.codex-plugin/plugin.json"),
        "utf8",
      ),
    ) as { name: string; hooks: string };
    expect(pluginManifest).toMatchObject({
      name: "arm-memory",
      hooks: "./hooks/hooks.json",
    });
    const hooksConfig = JSON.parse(
      await readFile(
        path.resolve(import.meta.dirname, "../hooks/hooks.json"),
        "utf8",
      ),
    ) as { hooks: { UserPromptSubmit: Array<{ hooks: unknown[] }> } };
    expect(hooksConfig.hooks.UserPromptSubmit[0]?.hooks).toHaveLength(1);
    expect(existsSync(path.resolve(import.meta.dirname, "../.mcp.json"))).toBe(
      false,
    );
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 250));
    await client.stop();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if ((await client.status()) === undefined) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await workspace.cleanup();
  }
}, 30_000);
