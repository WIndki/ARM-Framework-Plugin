import { Buffer } from "node:buffer";
import {
  type AnthropicLanguageModelOptions,
  createAnthropic,
} from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  generateText,
  type ImagePart,
  type LanguageModel,
  stepCountIs,
  ToolLoopAgent,
  tool,
} from "ai";
import type { ArmConfig } from "@/config/arm-config";
import { sanitizeErrorMessage } from "@/runtime/error-sanitize";
import { TimeoutMsSchema } from "@/types/request";
import { StagedMemoryOperationSchema } from "@/vault/staged-memory-transaction";
import type { MemorizerRunInput, MemorizerRunner } from "./memorizer-runner";
import { attachToolImages } from "./tool-images";
import {
  GlobSchema,
  GrepSchema,
  type MemorizerTools,
  ReadFileSchema,
} from "./tools";

type SdkProviderOptions = Parameters<typeof generateText>[0]["providerOptions"];

const anthropicThinkingBudgets = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
} as const;

// 按提供商协议映射推理思考强度，默认 none 以降低后台记忆延迟与成本。
export function buildMemorizerProviderOptions(
  config: ArmConfig,
): SdkProviderOptions {
  const effort = config.reasoningEffort;
  switch (config.memorizerProvider) {
    case "openai":
      return {
        openai: {
          store: false,
          include: ["reasoning.encrypted_content"],
          ...(effort !== "default" && { reasoningEffort: effort }),
        },
      };
    case "anthropic": {
      if (effort === "default") return undefined;
      if (effort === "none")
        return { anthropic: { thinking: { type: "disabled" } } };
      const adaptive =
        /^claude-(?:opus-4-[678]|sonnet-4-6|(?:opus|sonnet|haiku|fable|mythos)-5)(?:-|$)/u.test(
          config.memorizerModel,
        );
      return {
        anthropic: {
          thinking: adaptive
            ? { type: "adaptive" }
            : {
                type: "enabled",
                budgetTokens: anthropicThinkingBudgets[effort],
              },
          effort: effort === "minimal" ? "low" : effort,
        } satisfies AnthropicLanguageModelOptions,
      };
    }
    case "openai-compatible":
      return effort === "default"
        ? undefined
        : { openaiCompatible: { reasoningEffort: effort } };
  }
}

export class AiSdkMemorizerRunner implements MemorizerRunner {
  private readonly config: ArmConfig;

  constructor(config: ArmConfig) {
    this.config = config;
  }

  async testConnection(timeoutMs = 10_000): Promise<{
    readonly ok: boolean;
    readonly provider: string;
    readonly model: string;
    readonly latencyMs: number;
    readonly message: string;
  }> {
    TimeoutMsSchema.max(60_000).parse(timeoutMs);
    const startedAt = performance.now();
    const provider = this.config.memorizerProvider;
    const model = this.config.memorizerModel;
    if (provider === "openai-compatible" && !this.config.baseUrl)
      return {
        ok: false,
        provider,
        model,
        latencyMs: Math.round(performance.now() - startedAt),
        message: "baseUrl is required for openai-compatible",
      };
    const apiKey = this.config.apiKey ?? process.env[this.config.apiKeyEnv];
    if (!apiKey)
      return {
        ok: false,
        provider,
        model,
        latencyMs: Math.round(performance.now() - startedAt),
        message: `Missing API key in ${this.config.apiKeyEnv}`,
      };
    const providerOptions = buildMemorizerProviderOptions({
      ...this.config,
      reasoningEffort: "none",
    });
    try {
      await generateText({
        model: this.model(),
        prompt: "Reply with OK.",
        maxOutputTokens: 16,
        maxRetries: 0,
        ...(providerOptions !== undefined && { providerOptions }),
        abortSignal: AbortSignal.timeout(timeoutMs),
      });
      return {
        ok: true,
        provider,
        model,
        latencyMs: Math.round(performance.now() - startedAt),
        message: "Provider connection succeeded",
      };
    } catch (cause) {
      return {
        ok: false,
        provider,
        model,
        latencyMs: Math.round(performance.now() - startedAt),
        message: sanitizeErrorMessage(cause),
      };
    }
  }

  private model(): LanguageModel {
    const { apiKeyEnv, baseUrl, memorizerModel, memorizerProvider } =
      this.config;
    const apiKey = this.config.apiKey ?? process.env[apiKeyEnv];
    if (!apiKey) throw new Error(`Missing API key in ${apiKeyEnv}`);
    const options = {
      apiKey,
      ...(baseUrl !== undefined && { baseURL: baseUrl }),
    };
    switch (memorizerProvider) {
      case "openai":
        return createOpenAI(options)(memorizerModel);
      case "anthropic":
        return createAnthropic(options)(memorizerModel);
      case "openai-compatible": {
        if (!baseUrl)
          throw new Error("baseUrl is required for openai-compatible");
        return createOpenAICompatible({
          ...options,
          baseURL: baseUrl,
          name: "arm",
        }).chatModel(memorizerModel);
      }
    }
  }

  async runBatch(input: MemorizerRunInput, tools: MemorizerTools | undefined) {
    const compatible = this.config.memorizerProvider === "openai-compatible";
    const providerOptions = buildMemorizerProviderOptions(this.config);
    const images = new Map<string, ImagePart>();
    const agent = new ToolLoopAgent({
      model: this.model(),
      instructions: input.systemPrompt,
      maxRetries: 2,
      timeout: 90_000,
      stopWhen: stepCountIs(tools ? 16 : 1),
      ...(providerOptions !== undefined && { providerOptions }),
      ...(compatible && {
        prepareStep: ({ messages }) => ({
          messages: attachToolImages(messages, images),
        }),
      }),
      ...(tools && {
        tools: {
          read_file: tool({
            description:
              "Read numbered workspace or registered trajectory lines, or load an image.",
            inputSchema: ReadFileSchema,
            execute: tools.read_file,
            toModelOutput: ({ output, toolCallId }) => {
              if (output.type === "text")
                return { type: "text", value: output.text };
              if (compatible) {
                images.set(toolCallId, {
                  type: "image",
                  image: output.data,
                  mediaType: output.mediaType,
                });
                return {
                  type: "text",
                  value: `Image attached for call ${toolCallId}`,
                };
              }
              return {
                type: "content",
                value: [
                  {
                    type: "image-data",
                    data: Buffer.from(output.data).toString("base64"),
                    mediaType: output.mediaType,
                  },
                ],
              };
            },
          }),
          grep: tool({
            description: "Search text with a regular expression.",
            inputSchema: GrepSchema,
            execute: tools.grep,
          }),
          glob: tool({
            description: "List workspace files using a glob pattern.",
            inputSchema: GlobSchema,
            execute: tools.glob,
          }),
          apply_patch: tool({
            description:
              "Apply localized unified diff hunks or roll the committed memory into an archive.",
            inputSchema: StagedMemoryOperationSchema,
            execute: tools.apply_patch,
          }),
        },
      }),
    });
    const result = await agent.generate({
      messages: [...input.messages],
      ...(input.abortSignal !== undefined && {
        abortSignal: input.abortSignal,
      }),
    });
    const usage = result.totalUsage;
    return {
      messages: attachToolImages(result.response.messages, images),
      text: result.text,
      usage: {
        input: usage.inputTokens ?? 0,
        output: usage.outputTokens ?? 0,
        cachedInput: usage.inputTokenDetails.cacheReadTokens ?? 0,
        reasoning: usage.outputTokenDetails.reasoningTokens ?? 0,
      },
    };
  }
}

export function testMemorizerConnection(config: ArmConfig, timeoutMs = 10_000) {
  return new AiSdkMemorizerRunner(config).testConnection(timeoutMs);
}
