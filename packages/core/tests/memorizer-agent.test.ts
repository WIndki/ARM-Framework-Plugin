import { expect, it } from "vitest";
import {
  ArmConfigSchema,
  loadArmConfigOverrides,
  resolveStateRoot,
} from "@/config/arm-config";
import { AiSdkMemorizerRunner } from "@/memorizer/ai-sdk-runner";
import { handoffMessages, MemorizerAgent } from "@/memorizer/memorizer-agent";
import type { MemorizerRunner } from "@/memorizer/memorizer-runner";
import { createMemorizerTools } from "@/memorizer/tools";
import { createTempWorkspace, createTestTrajectoryReader } from "@/testing";
import { StagedMemoryTransaction } from "@/vault/staged-memory-transaction";

it("includes all entries at a shared unit boundary and admits an oversized first unit", () => {
  const sdk = new AiSdkMemorizerRunner(ArmConfigSchema.parse({}));
  const agent = new MemorizerAgent(sdk, 3, 200);
  const entries = [
    {
      unit: 1,
      role: "user",
      parts: [{ type: "text", text: "Observed ".repeat(500) }],
    },
    {
      unit: 1,
      role: "assistant",
      parts: [{ type: "text", text: "Acknowledged" }],
    },
    { unit: 2, role: "user", parts: [{ type: "text", text: "Next unit" }] },
  ] as const;
  expect(agent.trajectoryBatchSize("transcript.jsonl", entries)).toBe(2);
  const imageEntries = Array.from({ length: 4 }, (_, index) => ({
    unit: index + 1,
    role: "user" as const,
    parts: [
      { type: "image_base64" as const, data: "AAAA", mimeType: "image/png" },
    ],
  }));
  const imageAgent = new MemorizerAgent(sdk, 3);
  expect(imageAgent.trajectoryBatchSize("transcript.jsonl", imageEntries)).toBe(
    3,
  );
});

it("coalesces consecutive tool results and the handoff request into one user message", () => {
  expect(
    handoffMessages([
      {
        role: "user",
        content: [{ type: "text", text: "Inspect the trajectory" }],
      },
      {
        role: "assistant",
        content: [
          {
            type: "tool-call",
            toolCallId: "read-1",
            toolName: "read_file",
            input: { path: "transcript.jsonl" },
          },
        ],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "read-1",
            toolName: "read_file",
            output: { type: "text", value: "First line" },
          },
        ],
      },
      { role: "user", content: "Summarize the background work so far." },
    ]),
  ).toEqual([
    { role: "user", content: "Inspect the trajectory" },
    { role: "assistant", content: "Tool called read_file read-1" },
    {
      role: "user",
      content:
        'Tool result read_file read-1 {"type":"text","value":"First line"}\n\nSummarize the background work so far.',
    },
  ]);
});

it.skipIf(process.env.ARM_REAL_LLM_TEST !== "1")(
  "alternates roles after real compaction and during handoff",
  async () => {
    const workspace = await createTempWorkspace();
    try {
      await workspace.vault.initialize();
      const reader = await createTestTrajectoryReader({
        workspaceRoot: workspace.workspaceRoot,
        records: [{ role: "user", text: "Observed detail ".repeat(320) }],
      });
      const { entries } = await reader.readSince(0);
      const snapshot = await workspace.vault.readSnapshot();
      const tools = createMemorizerTools({
        workspaceRoot: workspace.workspaceRoot,
        transaction: new StagedMemoryTransaction(workspace.vault, snapshot),
        maxImageBytes: 100,
      });
      const config = await loadArmConfigOverrides({
        stateRoot: resolveStateRoot(),
      });
      const sdk = new AiSdkMemorizerRunner(ArmConfigSchema.parse(config));
      const calls: Parameters<MemorizerRunner["runBatch"]>[0][] = [];
      const agent = new MemorizerAgent(
        {
          async runBatch(input, available) {
            calls.push(input);
            return sdk.runBatch(input, available);
          },
        },
        100,
        3000,
      );
      const batch = {
        sourceId: reader.sourceId,
        entries,
        memory: {
          memoryPath: ".arm/memories.md",
          version: 0,
          lines: 8,
          bytes: snapshot.activeContent.length,
          maxEpisodicId: 0,
          maxSemanticId: 0,
          rolloverRecommended: false,
        },
      };
      await agent.startBatch(batch, tools);
      agent.finishBatch();
      await agent.startBatch(batch, tools);
      expect(calls.map(({ purpose }) => purpose)).toEqual([
        "batch",
        "handoff",
        "batch",
      ]);
      expect(calls[2]?.messages.slice(0, 3)).toMatchObject([
        {
          role: "user",
          content: expect.stringMatching(
            /^Previous background memorization summary:\n/u,
          ),
        },
        {
          role: "assistant",
          content:
            "Understood. I will continue consolidating new trajectory batches from this summary.",
        },
        { role: "user" },
      ]);
      agent.finishBatch();
      expect(await agent.generateHandoffSummary()).toEqual(expect.any(String));
      expect(await agent.generateHandoffSummary()).toEqual(expect.any(String));
      agent.markHandoffSaved();
      await expect(agent.generateHandoffSummary()).resolves.toBeUndefined();
      for (const { messages } of calls.filter(
        ({ purpose }) => purpose === "handoff",
      )) {
        expect(messages[0]?.role).toBe("user");
        expect(messages.at(-1)).toMatchObject({
          role: "user",
          content: expect.stringContaining(
            "Summarize the background work so far.",
          ),
        });
        for (const [index, message] of messages.entries())
          expect(message.role).not.toBe(messages[index + 1]?.role);
      }
    } finally {
      await workspace.cleanup();
    }
  },
  120_000,
);
