import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ArmDaemonClient, JsonlTrajectoryReader } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { normalizeClaudePath } from "@/hooks";
import { ClaudeJsonlNormalizer } from "@/normalizer";

it("normalizes Claude text, image, tools, echo-loop JSONL, and MSYS paths", async () => {
  expect(
    ClaudeJsonlNormalizer(
      {
        message: {
          role: "assistant",
          content: [{ type: "text", text: "hello" }],
        },
      },
      1,
    ),
  ).toEqual({ role: "assistant", parts: [{ type: "text", text: "hello" }] });
  expect(normalizeClaudePath("/d/work/memories.jsonl")).toBe(
    "D:\\work\\memories.jsonl",
  );
  expect(
    ClaudeJsonlNormalizer(
      {
        role: "user",
        content: [
          { type: "image", source: { path: "diagram.png" } },
          {
            type: "tool_use",
            id: "call-1",
            name: "read",
            input: { path: "x" },
          },
          { type: "tool_result", tool_use_id: "call-1", content: "ok" },
        ],
      },
      2,
    ),
  ).toMatchObject({
    role: "user",
    parts: [
      { type: "image_path", path: "diagram.png" },
      { type: "tool_call" },
      { type: "tool_result" },
    ],
  });
  const workspace = await createTempWorkspace();
  try {
    const filename = path.join(workspace.workspaceRoot, "claude.jsonl");
    const records = [
      JSON.stringify({ message: { role: "user", content: "hello" } }),
      JSON.stringify({
        message: {
          role: "assistant",
          content:
            "before <!-- arm:delta:start version=1 -->private<!-- arm:delta:end --> after",
        },
      }),
    ];
    await writeFile(filename, `${records.join("\n")}\n`);
    const reader = new JsonlTrajectoryReader(
      "claude",
      filename,
      ClaudeJsonlNormalizer,
    );
    const result = await reader.readSince(0);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[1]?.parts).toEqual([
      { type: "text", text: "before  after" },
    ]);
  } finally {
    await workspace.cleanup();
  }
});

it("runs the built hooks as real child processes against ArmDaemon", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const transcriptPath = path.join(workspace.workspaceRoot, "transcript.jsonl");
  const hook = fileURLToPath(new URL("../dist/hook.js", import.meta.url));
  const cli = fileURLToPath(new URL("../../cli/dist/bin.js", import.meta.url));
  const configPath = path.join(workspace.workspaceRoot, ".arm", "config.json");
  const client = new ArmDaemonClient({ stateRoot, entrypoint: cli });
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, JSON.stringify({ enabled: false }));
  await writeFile(
    transcriptPath,
    `${JSON.stringify({ type: "file-history-snapshot" })}\n`,
  );
  async function run(event: string) {
    const child = spawn(process.execPath, [hook, event], {
      cwd: process.cwd(),
      windowsHide: true,
      env: {
        ...process.env,
        ARM_STATE_DIR: stateRoot,
        ARM_CLI_ENTRYPOINT: cli,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.stdin.end(
      JSON.stringify({
        session_id: "claude-session",
        transcript_path: transcriptPath,
        cwd: workspace.workspaceRoot,
        hook_event_name: event,
      }),
    );
    const [code] = await once(child, "close");
    expect(code, Buffer.concat(stderr).toString("utf8")).toBe(0);
    return Buffer.concat(stdout).toString("utf8");
  }
  try {
    expect(await run("UserPromptSubmit")).toBe("");
    expect(await run("PostToolUse")).toBe("");
    expect(await run("SessionEnd")).toBe("");
    expect(await client.status()).toMatchObject({ pid: expect.any(Number) });
    const pluginManifest = fileURLToPath(
      new URL("../.claude-plugin/plugin.json", import.meta.url),
    );
    expect(await readFile(pluginManifest, "utf8")).not.toContain("mcp");
    expect(
      existsSync(fileURLToPath(new URL("../.mcp.json", import.meta.url))),
    ).toBe(false);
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
