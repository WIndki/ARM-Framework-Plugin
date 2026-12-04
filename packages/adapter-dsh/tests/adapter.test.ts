import { Buffer } from "node:buffer";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { zstdCompress } from "node:zlib";
import { ArmRuntime } from "@windki/arm-core";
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
            { type: "image", image_path: "a.png" },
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
    const slice = await reader.readSince(0);
    expect(slice.latestUnit).toBe(6);
    expect(slice.entries).toEqual([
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
        parts: [{ type: "text", text: "world" }],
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
    apply(ctx, { dshHome });
    const fakeRuntime = {
      vault: workspace.vault,
      registerReader: () => undefined,
      pullDelta: async () =>
        "<!-- arm:delta:start version=1 -->delta<!-- arm:delta:end -->",
      notifyTrajectory: async () => undefined,
      drain: async () => undefined,
    } as unknown as ArmRuntime;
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
              sessionId: "dsh-v4",
              cwd: workspace.workspaceRoot,
              ctx: agentCtxObj,
            });
          }
          return () => undefined;
        },
        effect: (setup) => {
          pluginDisposeForAgent = setup() ?? undefined;
        },
      },
      { runtime: fakeRuntime },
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
    expect(injectedDecision.messages[1]).toMatchObject({ role: "user" });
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
    const stateDir = path.join(workspace.workspaceRoot, ".arm", ".state");
    await expect(stat(stateDir)).resolves.toBeDefined();
    await dispose?.();
  } finally {
    await workspace.cleanup();
  }
});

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
    let dispose: (() => void) | undefined;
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
      effect: (setup: () => undefined | (() => void)) => {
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
    await handlers.get("tools/post-execute")?.(() => "ok");
    await handlers.get("turn/end")?.();
    await handlers.get("agent/turn-stopping")?.();
    dispose?.();
    await runtime.drain(2000);
    expect(events).toEqual([
      "agent/pre-step",
      "tools/post-execute",
      "tools/result",
      "turn/end",
      "agent/turn-stopping",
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
