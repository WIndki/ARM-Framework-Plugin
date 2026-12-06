import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import {
  ArmConfigOverridesSchema,
  ArmRuntime,
  readWorkspaceStatus,
  readWorkspaceTelemetry,
  saveArmConfig,
} from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import {
  OpenClawJsonlNormalizer,
  OpenClawPluginConfigSchema,
  openclawPlugin,
  resolveOpenClawSessionFile,
} from "@/index";

it("provides context hooks without tools", () => {
  expect(() =>
    resolveOpenClawSessionFile({
      agentId: "main",
      sessionId: "../escape",
      sessionFile: "any.jsonl",
    }),
  ).toThrow();
  expect(() =>
    resolveOpenClawSessionFile({
      agentId: "../escape",
      sessionId: "s1",
      sessionFile: "any.jsonl",
    }),
  ).toThrow();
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
  try {
    process.env.OPENCLAW_STATE_DIR = " C:/env-state ";
    expect(
      resolveOpenClawSessionFile({
        stateDir: " ",
        sessionFile: " ",
        agentId: "main",
        sessionId: "s1",
      }),
    ).toBe(path.resolve("C:/env-state", "agents/main/sessions/s1.jsonl"));
    process.env.OPENCLAW_STATE_DIR = " ";
    expect(
      resolveOpenClawSessionFile({
        stateDir: "",
        agentId: "main",
        sessionId: "s1",
      }),
    ).toBe(path.join(homedir(), ".openclaw/agents/main/sessions/s1.jsonl"));
    expect(
      resolveOpenClawSessionFile({
        stateDir: "C:/explicit-state",
        agentId: "main",
        sessionId: "s1",
      }),
    ).toContain("explicit-state");
  } finally {
    if (originalStateDir === undefined) delete process.env.OPENCLAW_STATE_DIR;
    else process.env.OPENCLAW_STATE_DIR = originalStateDir;
  }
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

it("keeps manifest properties and constraints aligned with the ARM config schema", async () => {
  const filename = path.resolve(import.meta.dirname, "../openclaw.plugin.json");
  const { configSchema } = JSON.parse(await readFile(filename, "utf8"));
  const properties = ArmConfigOverridesSchema.toJSONSchema().properties ?? {};
  expect(Object.keys(configSchema.properties).sort()).toEqual(
    Object.keys(properties).sort(),
  );
  for (const [key, property] of Object.entries(properties)) {
    for (const field of [
      "type",
      "enum",
      "format",
      "pattern",
      "minimum",
      "exclusiveMinimum",
      "maximum",
    ] as const) {
      expect(configSchema.properties[key][field], `${key}.${field}`).toEqual(
        typeof property === "object" ? property[field] : undefined,
      );
    }
  }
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

it("creates a runtime on demand, honors config and deduplicates both hook orders", async () => {
  const workspace = await createTempWorkspace();
  const handlers = new Map<
    string,
    (event: unknown, context: Record<string, unknown>) => unknown
  >();
  const context = {
    workspaceDir: workspace.workspaceRoot,
    sessionId: "session-1",
    runId: "",
  };
  const scope = {
    workspaceRoot: workspace.workspaceRoot,
    sessionId: context.sessionId,
    config: { memoryScope: "session", enabled: true } as const,
  };
  const sessionDirectory = path.join(
    workspace.vault.memoryDirectory,
    "sessions",
    context.sessionId,
  );
  const beforePromptBuild = "before_prompt_build";
  const beforeAgentStart = "before_agent_start";
  const configFile = path.join(workspace.vault.memoryDirectory, "config.json");
  const sessionFile = path.join(workspace.workspaceRoot, "metadata.jsonl");
  try {
    openclawPlugin.register({
      pluginConfig: {
        enabled: true,
        memoryScope: "session",
        maxImageBytes: 1024,
      },
      on(event, handler) {
        handlers.set(event, handler);
      },
    });
    await expect(stat(workspace.vault.memoryDirectory)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await mkdir(workspace.vault.memoryDirectory);
    await writeFile(configFile, "{");
    await expect(
      handlers.get(beforePromptBuild)?.({}, context),
    ).rejects.toThrow(SyntaxError);
    await writeFile(configFile, JSON.stringify({ enabled: false }));
    await handlers.get(beforeAgentStart)?.({}, { ...context, runId: "first" });
    await handlers.get(beforePromptBuild)?.({}, context);
    await expect(
      stat(path.join(sessionDirectory, "memories.md")),
    ).resolves.toBeDefined();
    expect(await readWorkspaceTelemetry(scope)).toHaveLength(1);

    await writeFile(sessionFile, "{}\n");
    await Promise.all([
      handlers.get("agent_end")?.({}, { ...context, sessionFile }),
      handlers.get("session_end")?.({}, context),
    ]);
    expect(await readWorkspaceStatus(scope)).toMatchObject({
      cursors: { [context.sessionId]: { completedUnit: 1 } },
    });
    await handlers.get(beforePromptBuild)?.({}, context);
    await handlers.get(beforeAgentStart)?.({}, { ...context, runId: "second" });
    expect(
      (await readWorkspaceTelemetry(scope)).filter(
        (record) => record.event === "pull",
      ),
    ).toHaveLength(2);
    await handlers.get("agent_end")?.({}, { ...context, sessionFile });
    await handlers.get(beforePromptBuild)?.({}, context);
    expect(
      (await readWorkspaceTelemetry(scope)).filter(
        (record) => record.event === "pull",
      ),
    ).toHaveLength(3);
  } finally {
    await handlers.get("session_end")?.({}, context);
    await workspace.cleanup();
  }
}, 20_000);

it("rejects a source ID already registered for another workspace on an injected runtime", async () => {
  const first = await createTempWorkspace();
  const second = await createTempWorkspace();
  const runtime = await ArmRuntime.create({
    workspaceRoot: first.workspaceRoot,
    config: { enabled: true, memoryScope: "workspace" },
  });
  const handlers = new Map<
    string,
    (event: unknown, context: Record<string, unknown>) => unknown
  >();
  openclawPlugin.register({
    runtime,
    on: (event, handler) => handlers.set(event, handler),
  });
  const a = {
    sessionId: "shared",
    workspaceDir: first.workspaceRoot,
    sessionFile: path.join(first.workspaceRoot, "session.jsonl"),
  };
  const b = {
    ...a,
    workspaceDir: second.workspaceRoot,
    sessionFile: path.join(second.workspaceRoot, "session.jsonl"),
  };
  try {
    await writeFile(a.sessionFile, "{}\n");
    await writeFile(b.sessionFile, "{}\n{}\n");
    await handlers.get("agent_end")?.({}, a);
    await expect(handlers.get("agent_end")?.({}, b)).rejects.toThrow(
      "source is already in use",
    );
    await handlers.get("session_end")?.({}, b);
    await expect(
      runtime.notifyTrajectory(a.sessionId),
    ).resolves.toBeUndefined();
  } finally {
    await handlers.get("session_end")?.({}, a);
    await first.cleanup();
    await second.cleanup();
  }
}, 20_000);

it("retires the workspace reader when session_end omits the workspace", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const runtime = await ArmRuntime.create({
    workspaceRoot,
    config: { enabled: true, memoryScope: "workspace" },
  });
  const handlers = new Map<
    string,
    (event: unknown, context: Record<string, unknown>) => unknown
  >();
  openclawPlugin.register({
    runtime,
    on: (event, handler) => handlers.set(event, handler),
  });
  const sessionId = "session-1";
  const sessionFile = path.join(workspaceRoot, "session.jsonl");
  const context = { workspaceDir: workspaceRoot, sessionId, sessionFile };
  try {
    await writeFile(sessionFile, "{}\n");
    await handlers.get("before_prompt_build")?.({}, context);
    await handlers.get("agent_end")?.({}, context);
    await handlers.get("session_end")?.({}, { sessionId });
    expect((await runtime.store.read()).cursors[sessionId]?.completedUnit).toBe(
      1,
    );
    await expect(runtime.notifyTrajectory(sessionId)).rejects.toThrow(
      "Unregistered trajectory",
    );
  } finally {
    await handlers.get("session_end")?.({}, context);
    await workspace.cleanup();
  }
}, 15_000);

it("pulls for an identified turn after an anonymous turn on the same hook", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const handlers = new Map<
    string,
    (event: unknown, context: Record<string, unknown>) => unknown
  >();
  openclawPlugin.register({
    pluginConfig: { enabled: true, memoryScope: "workspace" },
    on: (event, handler) => handlers.set(event, handler),
  });
  const context = { workspaceDir: workspaceRoot, sessionId: "session-1" };
  const pulls = async () =>
    (await readWorkspaceTelemetry({ workspaceRoot })).filter(
      ({ event }) => event === "pull",
    );
  try {
    await handlers.get("before_prompt_build")?.({}, context);
    await handlers.get("before_prompt_build")?.(
      {},
      { ...context, runId: "second" },
    );
    expect(await pulls()).toHaveLength(2);
    await handlers.get("before_agent_start")?.({}, context);
    expect(await pulls()).toHaveLength(2);
    await handlers.get("before_agent_start")?.({}, context);
    expect(await pulls()).toHaveLength(3);
  } finally {
    await handlers.get("session_end")?.({}, context);
    await workspace.cleanup();
  }
}, 15_000);

it.each(["explicit workspaces", "one ended explicitly", "fallback workspace"])(
  "retires every tracked workspace on rootless session_end (%s)",
  async (scenario) => {
    const first = await createTempWorkspace();
    const second = await createTempWorkspace();
    const sessionId = "shared-session";
    const contexts = [first, second].map(({ workspaceRoot }) => ({
      workspaceRoot,
      sessionId,
      sessionFile: path.join(workspaceRoot, "session.jsonl"),
    }));
    const handlers = new Map<
      string,
      (event: unknown, context: Record<string, unknown>) => unknown
    >();
    openclawPlugin.register({
      on: (event, handler) => handlers.set(event, handler),
    });
    const originalCwd = process.cwd();
    try {
      if (scenario === "fallback workspace") process.chdir(first.workspaceRoot);
      for (const [index, context] of contexts.entries()) {
        await saveArmConfig(context, {
          enabled: true,
          memoryScope: "workspace",
        });
        await writeFile(context.sessionFile, "{}\n");
        const hookContext =
          scenario === "fallback workspace" && index === 0
            ? { sessionId, sessionFile: context.sessionFile }
            : { ...context, workspaceDir: context.workspaceRoot };
        await handlers.get("before_prompt_build")?.({}, hookContext);
        await handlers.get("agent_end")?.({}, hookContext);
        await saveArmConfig(context, {
          enabled: false,
          memoryScope: "workspace",
        });
      }
      if (scenario === "one ended explicitly")
        await handlers.get("session_end")?.({}, { ...contexts[0], sessionId });
      await handlers.get("session_end")?.({}, { sessionId });
      for (const context of contexts) {
        const { workspaceRoot } = context;
        const status = await readWorkspaceStatus({ workspaceRoot });
        expect(status.cursors[sessionId]?.completedUnit).toBe(1);
        await handlers.get("before_prompt_build")?.({}, context);
        const telemetry = await readWorkspaceTelemetry({ workspaceRoot });
        expect(telemetry.filter(({ event }) => event === "pull")).toHaveLength(
          1,
        );
      }
    } finally {
      process.chdir(originalCwd);
      for (const context of contexts)
        await handlers.get("session_end")?.({}, context);
      await first.cleanup();
      await second.cleanup();
    }
  },
  15_000,
);

it("reloads config after a session ends", async () => {
  const workspace = await createTempWorkspace();
  const handlers = new Map<
    string,
    (event: unknown, context: Record<string, unknown>) => unknown
  >();
  const context = {
    workspaceDir: workspace.workspaceRoot,
    sessionId: "reload",
  };
  const target = { workspaceRoot: workspace.workspaceRoot };
  openclawPlugin.register({
    on: (event, handler) => handlers.set(event, handler),
  });
  try {
    await saveArmConfig(target, { enabled: false });
    await handlers.get("before_prompt_build")?.({}, context);
    await handlers.get("session_end")?.({}, context);
    await saveArmConfig(target, { enabled: true, memoryScope: "session" });
    await handlers.get("before_prompt_build")?.({}, context);
    await expect(
      stat(
        path.join(
          workspace.vault.memoryDirectory,
          "sessions",
          "reload",
          "memories.md",
        ),
      ),
    ).resolves.toBeDefined();
  } finally {
    await handlers.get("session_end")?.({}, context);
    await workspace.cleanup();
  }
});
