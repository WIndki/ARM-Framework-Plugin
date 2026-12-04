import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ArmRuntime } from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import {
  OpenClawJsonlNormalizer,
  OpenClawPluginConfigSchema,
  openclawPlugin,
  resolveOpenClawSessionFile,
} from "@/index";

it("provides context hooks without tools", () => {
  expect(
    OpenClawJsonlNormalizer({ role: "user", content: "hello" }, 1),
  ).toMatchObject({ role: "user" });
  expect(
    resolveOpenClawSessionFile({
      stateDir: "C:/state",
      agentId: "main",
      sessionId: "s1",
    }),
  ).toContain("sessions");
  const originalStateDir = process.env.OPENCLAW_STATE_DIR;
  process.env.OPENCLAW_STATE_DIR = "C:/env-state";
  expect(
    resolveOpenClawSessionFile({
      stateDir: "C:/explicit-state",
      agentId: "main",
      sessionId: "s1",
    }),
  ).toContain("env-state");
  if (originalStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
  else process.env.OPENCLAW_STATE_DIR = originalStateDir;
  expect(
    OpenClawPluginConfigSchema.parse({ maxDeltaChars: 123 }).maxDeltaChars,
  ).toBe(123);
  expect(
    OpenClawJsonlNormalizer(
      {
        role: "assistant",
        content: [
          { type: "tool_call", name: "read", input: { path: "x" } },
          { type: "tool_result", output: "ok" },
        ],
      },
      2,
    ),
  ).toMatchObject({
    parts: [{ type: "tool_call" }, { type: "tool_result" }],
  });
  expect(openclawPlugin).toMatchObject({
    id: "arm-memory",
    name: expect.any(String),
    description: expect.any(String),
  });
});

it("uses real session files, one pre-turn pull and cached readers without tools", async () => {
  const workspace = await createTempWorkspace();
  const sessionFile = path.join(workspace.workspaceRoot, "session.jsonl");
  await writeFile(
    sessionFile,
    `${JSON.stringify({ role: "user", content: "hello" })}\n`,
  );
  const runtime = await ArmRuntime.create({
    workspaceRoot: workspace.workspaceRoot,
    config: { enabled: false },
  });
  const handlers = new Map<
    string,
    (event: unknown, context: Record<string, unknown>) => unknown
  >();
  let registerToolCalls = 0;
  const api = {
    runtime,
    pluginConfig: { maxDeltaChars: 6000 },
    on(
      event: string,
      handler: (event: unknown, context: Record<string, unknown>) => unknown,
    ) {
      handlers.set(event, handler);
    },
    registerTool() {
      registerToolCalls += 1;
    },
  };
  expect(() =>
    openclawPlugin.register({ ...api, pluginConfig: { unexpected: true } }),
  ).toThrow(/unexpected/u);
  expect(handlers.size).toBe(0);
  openclawPlugin.register(api);
  const context = {
    sessionId: "s1",
    agentId: "main",
    sessionFile,
    turnId: "t1",
  };
  expect(
    await handlers.get("before_prompt_build")?.({}, context),
  ).toBeUndefined();
  expect(
    await handlers.get("before_agent_start")?.({}, context),
  ).toBeUndefined();
  await handlers.get("agent_end")?.({}, context);
  await handlers.get("agent_end")?.({}, context);
  expect(registerToolCalls).toBe(0);
  await workspace.cleanup();
});
