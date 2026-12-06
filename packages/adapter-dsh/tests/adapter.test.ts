import { Buffer } from "node:buffer";
import { appendFile, mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { zstdCompress } from "node:zlib";
import {
  ArmRuntime,
  ObsidianVault,
  RuntimeSessions,
  readWorkspaceTelemetry,
  saveArmConfig,
  stringifyFrontmatter,
  stripArmDeltaBlocks,
} from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import {
  apply,
  createDshTrajectoryReader,
  DshJsonlNormalizer,
  DshSessionResolver,
} from "@/index";

const compressZstd = promisify(zstdCompress);

it("reads DSH v4 zstd sessions, preserves prefix order, handles agent/created and guards sessionId", async () => {
  const workspace = await createTempWorkspace();
  try {
    const dshHome = path.join(workspace.workspaceRoot, ".dsh-home");
    const sessionDir = path.join(dshHome, "sessions", "ws-hash", "dsh-v4");
    await mkdir(sessionDir, { recursive: true });
    const zstdFile = path.join(sessionDir, "session.v4.jsonl.zstd");
    const v4Lines = `${[
      JSON.stringify({ type: "session", version: 4, id: "dsh-v4" }),
      JSON.stringify({
        type: "system/message",
        seq: 1,
        data: {
          message: { role: "system", content: [{ type: "text", text: "sys" }] },
        },
      }),
      JSON.stringify({
        type: "user/message",
        seq: 2,
        data: {
          content: [
            {
              type: "text",
              text: "hello\n<!-- arm:delta:start version=1 -->echo<!-- arm:delta:end -->",
            },
            { type: "image", attachment: { path: "a.png" } },
          ],
        },
      }),
      JSON.stringify({
        type: "assistant/attempt",
        seq: 3,
        data: { turn: 1, step: 1, stream: [] },
      }),
      JSON.stringify({
        type: "assistant/message",
        seq: 4,
        data: {
          message: {
            role: "assistant",
            content: [
              { type: "reasoning", text: "thinking" },
              { type: "text", text: "world" },
              {
                type: "tool-call",
                id: "call-1",
                name: "read",
                arguments: { path: "a.png" },
              },
            ],
          },
        },
      }),
      JSON.stringify({
        type: "tool/result",
        seq: 5,
        data: { content: "tool-ok" },
      }),
    ].join("\n")}\n`;
    await writeFile(zstdFile, await compressZstd(Buffer.from(v4Lines, "utf8")));

    const resolver = new DshSessionResolver({ dshHome });
    expect(await resolver.resolve("dsh-v4")).toBe(zstdFile);
    await expect(resolver.resolve("../escape")).rejects.toThrow();

    const reader = createDshTrajectoryReader({
      sourceId: "dsh-v4",
      filename: zstdFile,
    });
    expect(await reader.getLatestUnit()).toBe(6);
    const numberedLine = await reader.readTextRange?.(5, 5, 1024);
    if (numberedLine === undefined) throw new Error("Missing trajectory line");
    expect(numberedLine).toMatch(/^5: .*world/u);
    expect(numberedLine).not.toContain("\r");
    expect(
      await reader.readTextRange?.(5, 5, Buffer.byteLength(numberedLine)),
    ).toBe(numberedLine);
    await expect(reader.readTextRange?.(0, 1, 1024)).rejects.toThrow();
    await expect(reader.readTextRange?.(2, 1, 1024)).rejects.toThrow();
    await expect(reader.readTextRange?.(5, 5, 8)).rejects.toThrow(RangeError);
    const slice = await reader.readSince(0);
    expect(slice.latestUnit).toBe(6);
    expect(slice.entries.flatMap(stripArmDeltaBlocks)).toEqual([
      {
        unit: 3,
        role: "user",
        parts: [
          { type: "text", text: "hello\n" },
          { type: "image_path", path: "a.png" },
        ],
      },
      {
        unit: 5,
        role: "assistant",
        parts: [
          { type: "text", text: "world" },
          {
            type: "tool_call",
            name: "read",
            input: '{"path":"a.png"}',
            callId: "call-1",
          },
        ],
      },
      {
        unit: 6,
        role: "tool",
        parts: [{ type: "text", text: "tool-ok" }],
      },
    ]);
    expect(
      await reader.validateRef({ source: "dsh-v4", startUnit: 3, endUnit: 6 }),
    ).toEqual({ valid: true });
    expect(
      (
        await reader.validateRef({
          source: "dsh-v4",
          startUnit: 1,
          endUnit: 99,
        })
      ).valid,
    ).toBe(false);

    const handlers = new Map<
      string,
      (...args: readonly unknown[]) => unknown
    >();
    let dispose: (() => unknown) | undefined;
    const ctx = {
      on: (
        event: string,
        handler: (...args: readonly unknown[]) => unknown,
      ) => {
        handlers.set(event, handler);
        return () => handlers.delete(event);
      },
      get: <T>(key: string) =>
        (key === "sessions"
          ? { id: "dsh-v4", cwd: workspace.workspaceRoot, path: zstdFile }
          : undefined) as T,
      effect: (setup: () => undefined | (() => unknown)) => {
        dispose = setup() ?? undefined;
      },
    };
    await saveArmConfig(
      { workspaceRoot: workspace.workspaceRoot },
      { enabled: true, memoryScope: "session" },
    );
    const vault = new ObsidianVault({
      workspaceRoot: workspace.workspaceRoot,
      memoryScope: "session",
      sessionId: "dsh-v4",
    });
    const memoryText = "Prefers local session memory";
    await vault.commitSnapshot({
      activeContent: stringifyFrontmatter(
        [
          "## Episodic",
          "",
          "Session preference (dsh-v4:L3) ^e1",
          "",
          "## Semantic",
          "",
          `${memoryText} [[#^e1]] ^s1`,
          "",
          "## Archive Index",
          "",
        ].join("\n"),
        { version: 1, status: "active", trajectory: ["dsh-v4"] },
      ),
      archives: {},
    });
    const runtime = await ArmRuntime.create({
      workspaceRoot: workspace.workspaceRoot,
      sessionId: "dsh-v4",
      stateRoot: workspace.workspaceRoot,
    });
    apply(ctx, { dshHome });
    const agentHandlers = new Map<
      string,
      (...args: readonly unknown[]) => unknown
    >();
    let agentDispose: (() => unknown) | undefined;
    const agentCtxObj = {
      on: (
        event: string,
        handler: (...args: readonly unknown[]) => unknown,
      ) => {
        agentHandlers.set(event, handler);
        return () => agentHandlers.delete(event);
      },
      effect: (setup: () => undefined | (() => unknown)) => {
        agentDispose = setup() ?? undefined;
      },
    };
    let pluginDisposeForAgent: (() => unknown) | undefined;
    apply(
      {
        on: (event, handler) => {
          if (event === "agent/created") {
            handler({
              agent: {
                session: {
                  id: "dsh-v4",
                  header: { cwd: workspace.workspaceRoot },
                },
                ctx: agentCtxObj,
              },
            });
          }
          return () => undefined;
        },
        effect: (setup) => {
          pluginDisposeForAgent = setup() ?? undefined;
        },
      },
      { runtime, dshHome },
    );
    const prefixMessage = { role: "system", content: "static-prefix" };
    const finalUser = { role: "user", content: "latest-question" };
    const injectedDecision = await (agentHandlers.get("agent/pre-step")?.(
      async () => ({
        startsRequestSeries: true,
        messages: [prefixMessage, finalUser],
      }),
    ) as Promise<{ startsRequestSeries: boolean; messages: unknown[] }>);
    expect(injectedDecision.startsRequestSeries).toBe(true);
    expect(injectedDecision.messages[0]).toEqual(prefixMessage);
    expect(injectedDecision.messages[1]).toMatchObject({
      id: expect.stringMatching(/^[\da-f-]{36}$/u),
      role: "user",
      source: { kind: "arm-memory", form: "recall" },
      content: [{ type: "text", text: expect.stringContaining(memoryText) }],
    });
    expect(injectedDecision.messages[2]).toEqual(finalUser);
    await agentDispose?.();
    await pluginDisposeForAgent?.();

    let nextCalled = 0;
    const stepDecision = await (handlers.get("agent/pre-step")?.(
      { id: "dsh-v4", cwd: workspace.workspaceRoot, path: zstdFile },
      async () => {
        nextCalled++;
        return { startsRequestSeries: true, messages: [] };
      },
    ) as Promise<Record<string, unknown>>);
    expect(nextCalled).toBe(1);
    expect(stepDecision).toMatchObject({ startsRequestSeries: true });
    const stateDir = path.join(vault.memoryDirectory, ".state");
    await expect(stat(stateDir)).resolves.toBeDefined();
    const otherSession = "dsh-other";
    const otherVault = new ObsidianVault({
      workspaceRoot: workspace.workspaceRoot,
      memoryScope: "session",
      sessionId: otherSession,
    });
    const otherDecision = { messages: [finalUser] };
    await expect(
      handlers.get("agent/pre-step")?.(
        { id: otherSession, cwd: workspace.workspaceRoot, path: zstdFile },
        async () => otherDecision,
      ),
    ).resolves.toBe(otherDecision);
    await expect(stat(otherVault.activeFilename)).resolves.toBeDefined();
    await dispose?.();
  } finally {
    await workspace.cleanup();
  }
}, 20_000);

it("handles plain DSH JSONL and explicit runtime injection", async () => {
  const workspace = await createTempWorkspace();
  try {
    const filename = path.join(workspace.workspaceRoot, "dsh.jsonl");
    await writeFile(
      filename,
      `${JSON.stringify({
        role: "user",
        content: [
          { type: "text", text: "hello" },
          { type: "image", image_path: "a.png" },
        ],
      })}\n`,
    );
    const reader = createDshTrajectoryReader({ sourceId: "dsh-s1", filename });
    const runtime = await ArmRuntime.create({
      workspaceRoot: workspace.workspaceRoot,
      config: { enabled: false },
    });
    runtime.registerReader(reader);
    const events: string[] = [];
    const handlers = new Map<
      string,
      (...args: readonly unknown[]) => unknown
    >();
    let dispose: (() => unknown) | undefined;
    const ctx = {
      on: (
        event: string,
        handler: (...args: readonly unknown[]) => unknown,
      ) => {
        events.push(event);
        handlers.set(event, handler);
      },
      get: <T>(key: string) =>
        (key === "sessions" ? { id: "dsh-s1", path: filename } : runtime) as T,
      effect: (setup: () => undefined | (() => unknown)) => {
        dispose = setup() ?? undefined;
      },
    };
    apply(ctx, { runtime });
    const entries = await reader.readSince(0);
    expect(entries.entries).toHaveLength(1);
    await (handlers.get("agent/pre-step")?.(
      { id: "dsh-s1", path: filename },
      () => undefined,
    ) as Promise<unknown>);
    const decision = { kind: "accept" };
    const invalidEvent = { id: "../invalid" };
    await expect(
      handlers.get("tools/post-execute")?.(
        invalidEvent,
        { output: "ok" },
        () => decision,
      ),
    ).resolves.toBe(decision);
    const error = Error("tool failure");
    await expect(
      handlers.get("tools/post-execute")?.(
        invalidEvent,
        { output: "failed" },
        () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    await handlers.get("turn/end")?.();
    await handlers.get("agent/turn-stopping")?.();
    await dispose?.();
    await runtime.drain(2000);
    expect(events).toEqual([
      "agent/pre-step",
      "tools/post-execute",
      "tools/result",
      "turn/end",
      "agent/turn-stopping",
      "session/event",
      "agent/created",
    ]);
    expect(
      DshJsonlNormalizer(
        { role: "user", content: [{ type: "text", text: "hello" }] },
        1,
      ),
    ).toMatchObject({ role: "user" });
    expect(
      DshJsonlNormalizer({ role: "user", content: [{ type: "unknown" }] }, 2),
    ).toBeNull();
  } finally {
    await workspace.cleanup();
  }
});

function cordisContext() {
  const handlers = new Map<string, (...args: readonly unknown[]) => unknown>();
  let dispose: (() => unknown) | undefined;
  return {
    handlers,
    on(event: string, handler: (...args: readonly unknown[]) => unknown) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    effect(setup: () => undefined | (() => unknown)) {
      dispose = setup();
    },
    dispose: () => dispose?.(),
  };
}

it("shares one workspace runtime and retires child readers after the final session", async () => {
  const workspace = await createTempWorkspace();
  const workspaceRoot = workspace.workspaceRoot;
  const sessions = new RuntimeSessions();
  const plugin = cordisContext();
  const first = cordisContext();
  const second = cordisContext();
  const config = { workspaceRoot };
  try {
    await saveArmConfig(config, { enabled: true, memoryScope: "workspace" });
    const [runtime, shared] = await Promise.all([
      sessions.run(workspaceRoot, "first", async (active) => active),
      sessions.run(workspaceRoot, "second", async (active) => active),
    ]);
    expect(runtime).toBeInstanceOf(ArmRuntime);
    expect(runtime).toBe(shared);
    await sessions.close(async () => {});
    if (!runtime) throw new Error("Workspace runtime was not created");
    apply(plugin, { runtime });
    const filename = path.join(workspaceRoot, "old.jsonl.zstd");
    const replacement = path.join(workspaceRoot, "new.jsonl.zstd");
    const other = path.join(workspaceRoot, "other.jsonl.zstd");
    const data = await compressZstd(
      Buffer.from('{"type":"session","version":4}\r\n'),
    );
    await Promise.all(
      [filename, replacement, other].map((file) => writeFile(file, data)),
    );
    const firstSession = { id: "first", cwd: workspaceRoot, path: filename };
    const secondSession = { id: "second", cwd: workspaceRoot, path: other };
    plugin.handlers.get("agent/created")?.({
      session: firstSession,
      ctx: first,
    });
    plugin.handlers.get("agent/created")?.({
      session: secondSession,
      ctx: second,
    });
    await Promise.all([
      first.handlers.get("turn/end")?.(),
      second.handlers.get("turn/end")?.(),
    ]);
    await plugin.handlers.get("tools/post-execute")?.(
      firstSession,
      () => undefined,
    );
    await plugin.handlers.get("agent/turn-stopping")?.(firstSession);
    expect(
      (await readWorkspaceTelemetry(config)).filter(
        (item) => item.event === "notify",
      ),
    ).toHaveLength(2);
    await plugin.handlers.get("agent/turn-stopping")?.({
      ...firstSession,
      path: replacement,
    });
    await first.dispose();
    await expect(runtime.notifyTrajectory("first")).resolves.toBeUndefined();
    await expect(runtime.notifyTrajectory("second")).resolves.toBeUndefined();
    await plugin.dispose();
    await expect(runtime.notifyTrajectory("first")).rejects.toThrow(
      "Unregistered trajectory",
    );
    await expect(runtime.notifyTrajectory("second")).rejects.toThrow(
      "Unregistered trajectory",
    );
    expect(runtime.scheduler.busy).toBe(false);
  } finally {
    await plugin.dispose();
    await workspace.cleanup();
  }
}, 15_000);

it("keeps the child scope when the active session changes and its transcript appears later", async () => {
  const workspace = await createTempWorkspace();
  const child = cordisContext();
  const parent = cordisContext();
  const { workspaceRoot } = workspace;
  const dshHome = path.join(workspaceRoot, ".dsh");
  const filename = path.join(
    dshHome,
    "sessions",
    "workspace",
    "child",
    "child.jsonl",
  );
  const active = { id: "child", cwd: workspaceRoot };
  const runtime = await ArmRuntime.create({ workspaceRoot });
  try {
    apply(
      {
        ...parent,
        get: <T>(key: string) => (key === "sessions" ? active : undefined) as T,
      },
      { runtime, dshHome, sourceId: "child-source" },
    );
    parent.handlers.get("agent/created")?.({ ctx: child, sessionId: "child" });
    active.id = "next";
    active.cwd = path.join(workspaceRoot, "next-workspace");
    await child.handlers.get("turn/end")?.();
    await child.handlers.get("agent/pre-step")?.();
    await mkdir(path.dirname(filename), { recursive: true });
    await writeFile(filename, "{}\n");
    await child.handlers.get("session/event")?.({ type: "turn/end" });
    await runtime.drain(2000);
    const events = await readWorkspaceTelemetry({ workspaceRoot });
    expect(events.filter(({ event }) => event === "notify")).toEqual([
      expect.objectContaining({ sourceId: "child-source" }),
    ]);
    expect(events.filter(({ event }) => event === "pull")).toHaveLength(1);
    expect(() =>
      parent.handlers.get("agent/pre-step")?.({
        id: "new.session",
        cwd: workspaceRoot,
      }),
    ).toThrow();
  } finally {
    await child.dispose();
    await parent.dispose();
    await workspace.cleanup();
  }
}, 15_000);

it("keeps complete JSONL rows during an interrupted append of a Zstd frame", async () => {
  const workspace = await createTempWorkspace();
  const filename = path.join(workspace.workspaceRoot, "session.jsonl.zstd");
  const reader = createDshTrajectoryReader({ sourceId: "zstd", filename });
  try {
    const first = await compressZstd(
      Buffer.from('{"role":"user","content":"first"}\n'),
    );
    const second = await compressZstd(
      Buffer.from('{"role":"assistant","content":"second 🧠"}\n'),
    );
    await writeFile(filename, Buffer.concat([first, second.subarray(0, -4)]));
    expect(await reader.readSince(0)).toEqual({
      latestUnit: 1,
      entries: [
        { unit: 1, role: "user", parts: [{ type: "text", text: "first" }] },
      ],
    });
    await writeFile(filename, Buffer.concat([first, second]));
    expect(await reader.readSince(1)).toEqual({
      latestUnit: 2,
      entries: [
        {
          unit: 2,
          role: "assistant",
          parts: [{ type: "text", text: "second 🧠" }],
        },
      ],
    });
    const closingRead = reader.getLatestUnit();
    await reader.close?.();
    expect(await closingRead).toBe(2);
    await writeFile(filename, "invalid zstd data");
    await expect(reader.getLatestUnit()).rejects.toThrow();
  } finally {
    await reader.close?.();
    await workspace.cleanup();
  }
});

it.each(["child", "plugin"] as const)(
  "checks buffered transcript writes and refreshes the final revision on %s disposal",
  async (owner) => {
    const workspace = await createTempWorkspace();
    const { workspaceRoot } = workspace;
    const runtime = await ArmRuntime.create({
      workspaceRoot,
      stateRoot: workspaceRoot,
    });
    const plugin = cordisContext();
    const child = cordisContext();
    const filename = path.join(workspaceRoot, "session.jsonl");
    const session = { id: "session", cwd: workspaceRoot, path: filename };
    const event = { session, type: "turn/end" };
    const completed = async () =>
      (await runtime.store.read()).cursors[session.id]?.completedUnit;
    try {
      await writeFile(filename, "{}\n");
      apply(plugin, { runtime });
      if (owner === "child") {
        plugin.handlers.get("agent/created")?.({ session, ctx: child });
      }
      const context = owner === "child" ? child : plugin;
      await context.handlers.get("session/event")?.(event);
      await runtime.drain(2000);
      expect(await completed()).toBe(1);

      const flushed = delay(60).then(() => appendFile(filename, "{}\n"));
      await context.handlers.get("session/event")?.(event);
      await flushed;
      await expect.poll(completed, { timeout: 3000 }).toBe(2);

      const finalFlush = delay(60).then(() => appendFile(filename, "{}\n"));
      const notification = context.handlers.get("session/event")?.(event);
      await Promise.resolve();
      const closing = context.dispose();
      await Promise.all([notification, closing, finalFlush]);
      expect(await completed()).toBe(3);
    } finally {
      await plugin.dispose();
      await workspace.cleanup();
    }
  },
  15_000,
);

it("does not refresh a non-child session again on disposal after its trailing check", async () => {
  const workspace = await createTempWorkspace();
  const { workspaceRoot } = workspace;
  const runtime = await ArmRuntime.create({
    workspaceRoot,
    stateRoot: workspaceRoot,
  });
  const plugin = cordisContext();
  const filename = path.join(workspaceRoot, "session.jsonl");
  const session = { id: "session", cwd: workspaceRoot, path: filename };
  const event = { session, type: "turn/end" };
  const completed = async () =>
    (await runtime.store.read()).cursors[session.id]?.completedUnit;
  try {
    await writeFile(filename, "{}\n");
    apply(plugin, { runtime });
    await plugin.handlers.get("session/event")?.(event);
    await runtime.drain(2000);
    expect(await completed()).toBe(1);

    const flushed = delay(60).then(() => appendFile(filename, "{}\n"));
    await plugin.handlers.get("session/event")?.(event);
    await flushed;
    await expect.poll(completed, { timeout: 3000 }).toBe(2);

    await appendFile(filename, "{}\n");
    await plugin.dispose();
    expect(await completed()).toBe(2);
  } finally {
    await plugin.dispose();
    await workspace.cleanup();
  }
}, 15_000);

it("normalizes DSH V4 messages containing only a tool call or attachments", () => {
  const call = {
    type: "tool-call",
    id: "read-1",
    name: "read",
    arguments: '{"path":"diagram.png"}',
  };
  expect(
    DshJsonlNormalizer(
      { type: "assistant/message", data: { content: [call] } },
      1,
    ),
  ).toEqual({
    role: "assistant",
    parts: [
      {
        type: "tool_call",
        callId: "read-1",
        name: "read",
        input: call.arguments,
      },
    ],
  });
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=";
  const url = "https://example.invalid/diagram.png";
  const content = [
    { type: "image", attachment: { url } },
    { type: "image", attachment: { data, mediaType: "image/png" } },
    {
      type: "image",
      attachment: { name: "diagram.png", attachmentId: "att-123" },
    },
    { type: "image", attachment: { name: "scan.png", id: "legacy-id" } },
  ];
  expect(
    DshJsonlNormalizer({ type: "user/message", data: { content } }, 2),
  ).toEqual({
    role: "user",
    parts: [
      { type: "image_path", path: url },
      { type: "image_base64", data, mimeType: "image/png" },
      { type: "text", text: "[Image attachment: diagram.png · att-123]" },
      { type: "text", text: "[Image attachment: scan.png · legacy-id]" },
    ],
  });
});
