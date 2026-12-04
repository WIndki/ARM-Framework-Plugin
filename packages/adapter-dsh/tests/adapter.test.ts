import { writeFile } from "node:fs/promises";
import path from "node:path";
import { ArmRuntime } from "@arm/core";
import { createTempWorkspace } from "@arm/core/testing";
import { expect, it } from "vitest";
import { apply, createDshTrajectoryReader, DshJsonlNormalizer } from "@/index";

it("normalizes real DSH records and keeps integration tool-free", async () => {
  const workspace = await createTempWorkspace();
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
  const handlers = new Map<string, (...args: readonly unknown[]) => unknown>();
  let dispose: (() => void) | undefined;
  const ctx = {
    on: (event: string, handler: (...args: readonly unknown[]) => unknown) => {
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
    {},
  ) as Promise<unknown>);
  await handlers.get("tools/post-execute")?.();
  await handlers.get("agent/turn-stopping")?.();
  dispose?.();
  expect(events).toEqual([
    "agent/pre-step",
    "tools/post-execute",
    "agent/turn-stopping",
  ]);
  expect(
    DshJsonlNormalizer(
      { role: "user", content: [{ type: "text", text: "hello" }] },
      1,
    ),
  ).toMatchObject({
    role: "user",
  });
  expect(
    DshJsonlNormalizer({ role: "user", content: [{ type: "unknown" }] }, 2),
  ).toBeNull();
  await workspace.cleanup();
});
