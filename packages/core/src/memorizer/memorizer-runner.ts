import type { ModelMessage } from "ai";
import { z } from "zod";
import type { MemorizerTools } from "./tools";

export const TokenUsageSchema = z.strictObject({
  input: z.int().nonnegative(),
  output: z.int().nonnegative(),
  cachedInput: z.int().nonnegative(),
  reasoning: z.int().nonnegative(),
});
export type TokenUsage = z.infer<typeof TokenUsageSchema>;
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
