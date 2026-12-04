import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { JsonlTrajectoryReader } from "@arm/core";
import { createTempWorkspace } from "@arm/core/testing";
import { expect, it } from "vitest";
import { CodexJsonlNormalizer } from "@/normalizer";
import { CodexRolloutResolver } from "@/reader";

it("normalizes real response items, images and tool outputs", () => {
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
        payload: { type: "function_call_output", output: "done" },
      },
      2,
    ),
  ).toMatchObject({ role: "tool" });
  expect(
    CodexJsonlNormalizer(
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [
            { type: "input_image", image_url: "data:image/png;base64,abc" },
          ],
        },
      },
      3,
    ),
  ).toMatchObject({ role: "assistant", parts: [{ type: "image_path" }] });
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

it("resolves rollouts and evicts a stale cache entry", async () => {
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
