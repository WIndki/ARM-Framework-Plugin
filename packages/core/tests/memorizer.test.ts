import { Buffer } from "node:buffer";
import { symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ImagePart, ModelMessage } from "ai";
import { structuredPatch } from "diff";
import { expect, it } from "vitest";
import {
  ArmConfigSchema,
  loadArmConfigOverrides,
  saveArmConfig,
} from "@/config/arm-config";
import { buildMemorizerProviderOptions } from "@/memorizer/ai-sdk-runner";
import { MemorizerAgent } from "@/memorizer/memorizer-agent";
import { attachToolImages } from "@/memorizer/tool-images";
import { createMemorizerTools } from "@/memorizer/tools";
import { createTempWorkspace, ScriptedMemorizerRunner } from "@/testing";
import { ObsidianVault } from "@/vault/obsidian-vault";
import { StagedMemoryTransaction } from "@/vault/staged-memory-transaction";

it("compacts old tool payloads while preserving call and result IDs and the two newest batches", async () => {
  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const snapshot = await workspace.vault.readSnapshot();
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(workspace.vault, snapshot),
      maxImageBytes: 100,
    });
    const steps: ConstructorParameters<typeof ScriptedMemorizerRunner>[0] = [
      ...[1, 2, 3].map(
        (
          batch,
        ): ConstructorParameters<typeof ScriptedMemorizerRunner>[0][number] =>
          async (input, available) => {
            if (!available) throw new Error("Missing tools");
            const id = "call-" + batch;
            const result = await available.read_file({
              path: ".arm/memories.md",
            });
            if (batch === 3) {
              const history = input.messages.flatMap((message) =>
                message.role === "tool" ? message.content : [],
              );
              expect(history).toMatchObject([
                {
                  toolCallId: "call-1",
                  output: { value: "[Earlier tool output omitted]" },
                },
                {
                  toolCallId: "call-2",
                  output: { value: expect.stringContaining("payload-2") },
                },
              ]);
              expect(JSON.stringify(input.messages)).toContain(
                '"type":"tool-call","toolName":"read_file","toolCallId":"call-1"',
              );
              expect(JSON.stringify(input.messages)).not.toContain("payload-1");
            }
            return {
              text: "",
              usage: { input: 0, output: 0, cachedInput: 0, reasoning: 0 },
              messages: [
                {
                  role: "assistant",
                  content: [
                    {
                      type: "tool-call",
                      toolName: "read_file",
                      toolCallId: id,
                      input: { path: ".arm/memories.md" },
                    },
                  ],
                },
                {
                  role: "tool",
                  content: [
                    {
                      type: "tool-result",
                      toolName: "read_file",
                      toolCallId: id,
                      output: {
                        type: "text",
                        value:
                          "payload-" +
                          batch +
                          JSON.stringify(result).repeat(30),
                      },
                    },
                  ],
                },
              ],
            };
          },
      ),
      async (input, available) => {
        expect(available).toBeUndefined();
        expect(input.purpose).toBe("handoff");
        expect(
          input.messages.every(
            (message) =>
              message.role === "user" || message.role === "assistant",
          ),
        ).toBe(true);
        expect(input.messages).toContainEqual({
          role: "assistant",
          content: "Tool called read_file call-3",
        });
        expect(input.messages).toContainEqual({
          role: "user",
          content: expect.stringContaining("Tool result read_file call-3"),
        });
        return {
          text: "Continue editing",
          usage: { input: 0, output: 0, cachedInput: 0, reasoning: 0 },
          messages: [],
        };
      },
    ];
    const runner = new ScriptedMemorizerRunner(steps);
    const agent = new MemorizerAgent(runner, 100, 500);
    for (let batch = 1; batch <= 3; batch++) {
      await agent.startBatch(
        {
          sourceId: "transcript.jsonl",
          entries: [
            {
              unit: batch,
              role: "user",
              parts: [{ type: "text", text: "continue" }],
            },
          ],
          memory: snapshot.activeContent,
          memoryPath: ".arm/memories.md",
          rolloverRecommended: false,
          handoff: "Focus on current work",
        },
        tools,
      );
      agent.finishBatch(snapshot.activeContent);
    }
    await expect(agent.generateHandoffSummary()).resolves.toBe(
      "Continue editing",
    );
  } finally {
    await workspace.cleanup();
  }
});

it("keeps the committed prefix and compacts user images only after the byte budget is exceeded", async () => {
  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const snapshot = await workspace.vault.readSnapshot();
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(workspace.vault, snapshot),
      maxImageBytes: 30_000,
    });
    const inputs: (readonly ModelMessage[])[] = [];
    const prompts: string[] = [];
    const usage = { input: 0, output: 0, cachedInput: 0, reasoning: 0 };
    const runner = new ScriptedMemorizerRunner([
      ...[1, 2, 3, 4].map(
        () =>
          async (input: Parameters<ScriptedMemorizerRunner["runBatch"]>[0]) => {
            inputs.push(input.messages);
            prompts.push(input.systemPrompt);
            return { text: "", usage, messages: [] };
          },
      ),
      async (input, available) => {
        expect(available).toBeUndefined();
        expect(
          input.messages.every(
            ({ role }) => role !== "tool" && role !== "system",
          ),
        ).toBe(true);
        return { text: "summary ".repeat(300), usage, messages: [] };
      },
    ]);
    const agent = new MemorizerAgent(runner, 30_000, 11_000);
    const data = Buffer.alloc(6000, 65).toString("base64");
    for (let batch = 1; batch <= 4; batch++) {
      await agent.startBatch(
        {
          sourceId: "test.jsonl",
          memory: "Committed snapshot " + batch,
          memoryPath: ".arm/memories.md",
          rolloverRecommended: false,
          handoff: "Cold-start focus " + batch,
          entries: [
            {
              role: "user",
              unit: batch,
              parts: [
                { type: "image_base64", data, mimeType: "image/png" },
                {
                  type: "text",
                  text: batch === 4 ? "token budget ".repeat(2500) : "continue",
                },
              ],
            },
          ],
        },
        tools,
      );
      agent.finishBatch("Committed snapshot " + batch);
    }
    expect(new Set(prompts).size).toBe(1);
    expect(inputs[1]?.slice(0, 1)).toEqual(inputs[0]);
    expect(inputs[2]?.slice(0, 2)).toEqual(inputs[1]);
    expect(inputs[2]?.[0]).toMatchObject({
      role: "user",
      content: expect.arrayContaining([
        {
          type: "image",
          image: expect.any(Uint8Array),
          mediaType: "image/png",
        },
      ]),
    });
    expect(inputs[3]?.[0]).toMatchObject({
      role: "user",
      content: expect.arrayContaining([
        { type: "text", text: "[Earlier media omitted]" },
      ]),
    });
    expect(inputs[3]?.[2]).toEqual(inputs[2]?.[2]);
    const batchHeaders = inputs[3]?.map((message) =>
      message.role === "user" && Array.isArray(message.content)
        ? message.content[0]
        : undefined,
    );
    expect(batchHeaders).toMatchObject(
      [1, 2, 3, 4].map((batch) => ({
        text: expect.stringContaining("Committed snapshot " + batch),
      })),
    );
    expect(JSON.stringify(batchHeaders)).toContain("Cold-start focus 1");
    expect(JSON.stringify(batchHeaders)).not.toContain("Cold-start focus 2");
    expect(await agent.generateHandoffSummary()).toHaveLength(1500);
  } finally {
    await workspace.cleanup();
  }
});

it("attaches compatible-provider images after the paired tool results", () => {
  const image: ImagePart = {
    type: "image",
    image: Buffer.from([1, 2]),
    mediaType: "image/png",
  };
  const call: ModelMessage = {
    role: "assistant",
    content: [
      {
        type: "tool-call",
        toolCallId: "image-1",
        toolName: "read_file",
        input: { path: "photo.png" },
      },
    ],
  };
  const result: ModelMessage = {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: "image-1",
        toolName: "read_file",
        output: { type: "text", value: "Image attached for call image-1" },
      },
    ],
  };
  expect(
    attachToolImages([call, result], new Map([["image-1", image]])),
  ).toEqual([call, result, { role: "user", content: [image] }]);
  expect(attachToolImages([call, result], new Map([["other", image]]))).toEqual(
    [call, result],
  );
});

it("lists and searches .arm through a workspace junction without exposing configuration", async () => {
  const workspace = await createTempWorkspace();
  const target = path.join(workspace.workspaceRoot, "target");
  const alias = path.join(workspace.workspaceRoot, "alias");
  try {
    const vault = new ObsidianVault({ workspaceRoot: target });
    await vault.initialize();
    await saveArmConfig(
      { workspaceRoot: target },
      { apiKey: "secret-search-text" },
    );
    expect(await loadArmConfigOverrides({ workspaceRoot: target })).toEqual({
      apiKey: "secret-search-text",
    });
    await writeFile(
      path.join(vault.memoryDirectory, "notes.md"),
      "search-text on disk\n",
    );
    await symlink(
      target,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const aliasVault = new ObsidianVault({ workspaceRoot: alias });
    const snapshot = await aliasVault.readSnapshot();
    const transaction = new StagedMemoryTransaction(aliasVault, snapshot);
    const tools = createMemorizerTools({
      workspaceRoot: alias,
      transaction,
      maxImageBytes: 100,
    });
    const content = snapshot.activeContent + "\nsearch-text staged\n";
    await tools.apply_patch({
      mode: "patch",
      targetFile: "memories.md",
      patch: structuredPatch(
        "memories.md",
        "memories.md",
        snapshot.activeContent,
        content,
      ),
    });
    expect(await tools.glob({ pattern: "*", cwd: ".arm" })).toEqual([
      ".arm/memories.md",
      ".arm/notes.md",
    ]);
    expect(
      await tools.grep({ pattern: "search-text", path: ".arm" }),
    ).toMatchObject([
      { path: ".arm/memories.md", text: "search-text staged" },
      { path: ".arm/notes.md", text: "search-text on disk" },
    ]);
    await expect(tools.read_file({ path: ".arm/config.json" })).rejects.toThrow(
      "reserved",
    );
  } finally {
    await workspace.cleanup();
  }
});

it("maps reasoningEffort across providers and formats exact batch sourceId citations", async () => {
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({ memorizerProvider: "openai" }),
    ),
  ).toEqual({
    openai: {
      store: false,
      include: ["reasoning.encrypted_content"],
      reasoningEffort: "none",
    },
  });
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "openai",
        reasoningEffort: "default",
      }),
    ),
  ).toEqual({
    openai: {
      store: false,
      include: ["reasoning.encrypted_content"],
    },
  });
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "anthropic",
        reasoningEffort: "none",
      }),
    ),
  ).toEqual({
    anthropic: { thinking: { type: "disabled" } },
  });
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "anthropic",
        reasoningEffort: "low",
      }),
    ),
  ).toEqual({
    anthropic: {
      thinking: { type: "enabled", budgetTokens: 2048 },
      effort: "low",
    },
  });
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "anthropic",
        reasoningEffort: "default",
      }),
    ),
  ).toBeUndefined();
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "openai-compatible",
        reasoningEffort: "none",
      }),
    ),
  ).toEqual({ openaiCompatible: { reasoningEffort: "none" } });
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "openai-compatible",
        reasoningEffort: "default",
      }),
    ),
  ).toBeUndefined();

  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const snapshot = await workspace.vault.readSnapshot();
    const uuidSource = "019d5717-d77d-7d51-a210-189524c60187";
    let capturedSystem = "";
    let capturedPrompt = "";
    const runner = new ScriptedMemorizerRunner([
      async (input) => {
        capturedSystem = input.systemPrompt;
        capturedPrompt = JSON.stringify(input.messages);
        return {
          text: "",
          messages: [],
          usage: { input: 1, output: 1, cachedInput: 0, reasoning: 0 },
        };
      },
    ]);
    const agent = new MemorizerAgent(runner);
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(workspace.vault, snapshot),
      maxImageBytes: 100,
    });
    await agent.startBatch(
      {
        sourceId: uuidSource,
        entries: [
          { unit: 3, role: "user", parts: [{ type: "text", text: "hi" }] },
        ],
        memory: snapshot.activeContent,
        memoryPath: ".arm/memories.md",
        rolloverRecommended: false,
      },
      tools,
    );
    expect(capturedSystem).toContain("<sourceId>:L1-L2");
    expect(capturedPrompt).toContain(`Native source: ${uuidSource}`);
    expect(capturedPrompt).toContain(
      `Required citation format for this batch: (${uuidSource}:L3)`,
    );
  } finally {
    await workspace.cleanup();
  }
});
