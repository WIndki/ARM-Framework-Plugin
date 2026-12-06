import type { ModelMessage } from "ai";
import type { TokenUsage } from "@/types/domain";
import type { MemorizerTools } from "./tools";

export interface MemorizerRunInput {
  readonly systemPrompt: string;
  readonly messages: readonly ModelMessage[];
  readonly purpose: "batch" | "handoff";
  readonly abortSignal?: AbortSignal;
}
export interface MemorizerRunResult {
  readonly messages: readonly ModelMessage[];
  readonly text: string;
  readonly usage: TokenUsage;
}
export interface MemorizerRunner {
  runBatch(
    input: MemorizerRunInput,
    tools: MemorizerTools | undefined,
  ): Promise<MemorizerRunResult>;
}
