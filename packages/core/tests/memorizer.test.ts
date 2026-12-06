import { Buffer } from "node:buffer";
import { once } from "node:events";
import { mkdir, open, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import type { ImagePart, ModelMessage } from "ai";
import { structuredPatch } from "diff";
import { expect, it } from "vitest";
import {
  ArmConfigSchema,
  loadArmConfigOverrides,
  saveArmConfig,
} from "@/config/arm-config";
import {
  AiSdkMemorizerRunner,
  buildMemorizerProviderOptions,
} from "@/memorizer/ai-sdk-runner";
import { MemorizerAgent } from "@/memorizer/memorizer-agent";
import { attachToolImages } from "@/memorizer/tool-images";
import { createMemorizerTools } from "@/memorizer/tools";
import { readBoundedJsonInput } from "@/runtime/hook-utils";
import {
  createTempWorkspace,
  createTestTrajectoryReader,
  ScriptedMemorizerRunner,
} from "@/testing";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import { ObsidianVault } from "@/vault/obsidian-vault";
import { StagedMemoryTransaction } from "@/vault/staged-memory-transaction";

const memoryMetadata = {
  memoryPath: ".arm/memories.md",
  version: 0,
  lines: 8,
  bytes: 75,
  maxEpisodicId: 0,
  maxSemanticId: 0,
  rolloverRecommended: false,
};

it("sends an OpenAI Responses connection probe with a valid output budget", async () => {
  const requests: { url: string | undefined; body: unknown }[] = [];
  const server = createServer((request, response) => {
    void readBoundedJsonInput(request, 2000, 16 * 1024).then(
      (body) => {
        requests.push({ url: request.url, body });
        response.writeHead(401, {
          "content-type": "application/json",
          connection: "close",
        });
        response.end(
          JSON.stringify({ error: { message: "Credentials required" } }),
        );
      },
      (error: unknown) =>
        response.destroy(
          error instanceof Error ? error : new Error(String(error)),
        ),
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing HTTP address");
    const runner = new AiSdkMemorizerRunner(
      ArmConfigSchema.parse({
        memorizerProvider: "openai",
        apiKey: "local-network-test",
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
      }),
    );
    await expect(runner.testConnection()).resolves.toMatchObject({
      ok: false,
      message: expect.stringContaining("Credentials required"),
    });
    expect(requests).toEqual([
      {
        url: "/v1/responses",
        body: expect.objectContaining({ max_output_tokens: 16 }),
      },
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

it("reads staged memory and workspace files before memories.md exists", async () => {
  const workspace = await createTempWorkspace();
  try {
    await writeFile(
      path.join(workspace.workspaceRoot, "notes.md"),
      "Workspace notes\n",
    );
    const transaction = new StagedMemoryTransaction(workspace.vault, {
      activeContent: "## Episodic\n\n## Semantic\n",
      archives: {},
    });
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction,
      maxImageBytes: 100,
    });
    await expect(tools.read_file({ path: "notes.md" })).rejects.toMatchObject({
      code: "ENOENT",
    });
    await mkdir(workspace.vault.memoryDirectory);
    await expect(tools.read_file({ path: "notes.md" })).resolves.toEqual({
      type: "text",
      text: "1: Workspace notes",
    });
    await expect(
      tools.read_file({ path: "memories.md", startLine: 3 }),
    ).resolves.toEqual({
      type: "text",
      text: "3: ## Semantic",
    });
    await expect(
      tools.grep({ path: ".arm/memories.md", pattern: "Semantic" }),
    ).resolves.toEqual([
      { path: ".arm/memories.md", line: 3, text: "## Semantic" },
    ]);
    await expect(stat(workspace.vault.activeFilename)).rejects.toMatchObject({
      code: "ENOENT",
    });
  } finally {
    await workspace.cleanup();
  }
});

it("reads and searches numbered ranges in a trajectory larger than 2 MiB", async () => {
  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const reader = await createTestTrajectoryReader({
      workspaceRoot: workspace.workspaceRoot,
      sourceId: "test-session",
      records: [
        ...Array.from({ length: 280 }, () => ({
          role: "user",
          text: "你".repeat(3000),
        })),
        { role: "user", text: "Search target: exact value" },
      ],
    });
    expect((await stat(reader.filename)).size).toBeGreaterThan(2 * 1024 * 1024);
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(
        workspace.vault,
        await workspace.vault.readSnapshot(),
      ),
      maxImageBytes: 100,
      readers: [reader],
    });
    const text = JSON.stringify({
      role: "user",
      text: "Search target: exact value",
    });
    await expect(
      tools.read_file({ path: reader.sourceId, startLine: 281, endLine: 281 }),
    ).resolves.toEqual({
      type: "text",
      text: `281: ${text}`,
    });
    await expect(
      tools.grep({ path: reader.sourceId, pattern: "Search target:" }),
    ).resolves.toEqual([{ path: reader.sourceId, line: 281, text }]);
  } finally {
    await workspace.cleanup();
  }
});

it("returns a numbered trajectory line at the exact byte limit in readTextRange and grep", async () => {
  const workspace = await createTempWorkspace();
  try {
    const maxBytes = 2 * 1024 * 1024;
    const filename = path.join(workspace.workspaceRoot, "transcript.jsonl");
    const text = "exact 界";
    const overhead = Buffer.byteLength(`1: ${JSON.stringify({ text })}`);
    const line = JSON.stringify({
      text: text + "x".repeat(maxBytes - overhead),
    });
    await writeFile(filename, `${line}\r\n`);
    const reader = new JsonlTrajectoryReader(
      "transcript",
      filename,
      () => null,
    );
    expect(Buffer.byteLength(`1: ${line}`)).toBe(maxBytes);
    expect(await reader.readTextRange(1, 1, maxBytes)).toBe(`1: ${line}`);
    await expect(reader.readTextRange(1, 1, maxBytes - 1)).rejects.toThrow(
      "byte limit",
    );
    await workspace.vault.initialize();
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(
        workspace.vault,
        await workspace.vault.readSnapshot(),
      ),
      maxImageBytes: 100,
      readers: [reader],
    });
    expect(
      await tools.grep({ path: reader.sourceId, pattern: "exact" }),
    ).toEqual([{ path: reader.sourceId, line: 1, text: line }]);
  } finally {
    await workspace.cleanup();
  }
});

it("skips consecutive oversized units from saved offsets and recovers the grep batch size", async () => {
  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const marker = { role: "user", text: "Search target" };
    const oversized = { role: "user", text: "x".repeat(2 * 1024 * 1024) };
    const source = await createTestTrajectoryReader({
      workspaceRoot: workspace.workspaceRoot,
      records: [
        oversized,
        oversized,
        oversized,
        ...Array.from({ length: 300 }, () => marker),
      ],
    });
    const ranges: Array<[number, number]> = [];
    const offsets: number[] = [];
    class TrackedReader extends JsonlTrajectoryReader {
      override readTextRange(start: number, end: number, maxBytes?: number) {
        ranges.push([start, end]);
        const checkpoint = Reflect.get(this, "textCheckpoint") as {
          offset: number;
        };
        offsets.push(checkpoint.offset);
        return super.readTextRange(start, end, maxBytes);
      }
    }
    const reader = new TrackedReader(
      source.sourceId,
      source.filename,
      () => null,
    );
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(
        workspace.vault,
        await workspace.vault.readSnapshot(),
      ),
      maxImageBytes: 100,
      readers: [reader],
    });
    const hits = await tools.grep({
      path: reader.sourceId,
      pattern: marker.text,
      maxResults: 301,
    });
    expect(hits.map(({ line }) => line)).toEqual(
      Array.from({ length: 300 }, (_, index) => index + 4),
    );
    expect(ranges).toContainEqual([1, 1]);
    expect(ranges).toContainEqual([5, 6]);
    const oversizedBytes = Buffer.byteLength(JSON.stringify(oversized)) + 1;
    expect(offsets[ranges.findIndex(([start]) => start === 3)]).toBe(
      oversizedBytes,
    );
    expect(offsets[ranges.findIndex(([start]) => start === 4)]).toBe(
      2 * oversizedBytes,
    );
    expect(ranges).toContainEqual([131, 258]);
  } finally {
    await workspace.cleanup();
  }
});

it("propagates a byte cursor RangeError from grep", async () => {
  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const record = { role: "user", text: "Search target" };
    const source = await createTestTrajectoryReader({
      workspaceRoot: workspace.workspaceRoot,
      records: Array.from({ length: 300 }, () => record),
    });
    const newline = Buffer.byteLength(JSON.stringify(record)) + 1;
    class ChangedReader extends JsonlTrajectoryReader {
      override async readTextRange(
        start: number,
        end: number,
        maxBytes?: number,
      ) {
        if (start === 257) {
          const file = await open(this.filename, "r+");
          try {
            await file.write(Buffer.from(" "), 0, 1, 256 * newline - 1);
          } finally {
            await file.close();
          }
        }
        return super.readTextRange(start, end, maxBytes);
      }
    }
    const reader = new ChangedReader(
      source.sourceId,
      source.filename,
      () => null,
    );
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(
        workspace.vault,
        await workspace.vault.readSnapshot(),
      ),
      maxImageBytes: 100,
      readers: [reader],
    });
    await expect(
      tools.grep({
        path: reader.sourceId,
        pattern: record.text,
        maxResults: 500,
      }),
    ).rejects.toThrow("Trajectory byte cursor must end after a complete line");
  } finally {
    await workspace.cleanup();
  }
});

it("discards a failed memorizer batch and accepts a new batch", async () => {
  const workspace = await createTempWorkspace();
  try {
    await workspace.vault.initialize();
    const transaction = new StagedMemoryTransaction(
      workspace.vault,
      await workspace.vault.readSnapshot(),
    );
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction,
      maxImageBytes: 100,
    });
    const agent = new MemorizerAgent(
      new AiSdkMemorizerRunner(
        ArmConfigSchema.parse({
          memorizerProvider: "openai-compatible",
          apiKey: "unused",
        }),
      ),
    );
    const batch = { memory: memoryMetadata, entries: [] };
    await expect(
      agent.startBatch({ ...batch, sourceId: "first.jsonl" }, tools),
    ).rejects.toThrow("baseUrl is required");
    await expect(
      agent.startBatch({ ...batch, sourceId: "second.jsonl" }, tools),
    ).rejects.toThrow("already active");
    agent.discardBatch();
    await expect(agent.retry([], tools)).rejects.toThrow(
      "No active memorizer batch",
    );
    await expect(agent.generateHandoffSummary()).resolves.toBeUndefined();
    await expect(
      agent.startBatch({ ...batch, sourceId: "second.jsonl" }, tools),
    ).rejects.toThrow("baseUrl is required");
  } finally {
    await workspace.cleanup();
  }
});

it("compacts old tool payloads while preserving call and result IDs", async () => {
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
            const id = `call-${batch}`;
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
                  output: { value: "[Earlier tool output omitted]" },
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
    const agent = new MemorizerAgent(runner, 100, 2600);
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
          memory: memoryMetadata,
          handoff: "Focus on current work",
        },
        tools,
      );
      agent.finishBatch();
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
    const agent = new MemorizerAgent(runner, 30_000, 10_000);
    const data = Buffer.alloc(6000, 65).toString("base64");
    for (let batch = 1; batch <= 4; batch++) {
      await agent.startBatch(
        {
          sourceId: "test.jsonl",
          memory: { ...memoryMetadata, version: batch },
          handoff: `Cold-start focus ${batch}`,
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
      agent.finishBatch();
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
    const batchHeaders = inputs[3]?.map((message) =>
      message.role === "user" && Array.isArray(message.content)
        ? message.content[0]
        : undefined,
    );
    expect(batchHeaders).toMatchObject(
      [1, 2, 3, 4].map((batch) => ({
        text: expect.stringContaining(`"version":${batch}`),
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
    const content = `${snapshot.activeContent}\nsearch-text staged\n`;
    await tools.apply_patch({
      mode: "patch",
      targetFile: "memories.md",
      hunks: structuredPatch(
        "memories.md",
        "memories.md",
        snapshot.activeContent,
        content,
      ).hunks,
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

it.each([
  "claude-opus-4-7",
  "claude-opus-4-8",
  "claude-sonnet-4-6",
  "claude-opus-4-6",
])("uses adaptive thinking with %s", (memorizerModel) => {
  expect(
    buildMemorizerProviderOptions(
      ArmConfigSchema.parse({
        memorizerProvider: "anthropic",
        memorizerModel,
        reasoningEffort: "medium",
      }),
    ),
  ).toEqual({
    anthropic: { thinking: { type: "adaptive" }, effort: "medium" },
  });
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
        memorizerModel: "claude-opus-4-5",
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
        memory: memoryMetadata,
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
