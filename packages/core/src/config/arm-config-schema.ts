import { z } from "zod";

export const ReasoningEffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "default",
]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

const httpUrlPattern = "^https?://";
const fields = z.strictObject({
  enabled: z.boolean(),
  memorizerProvider: z.enum(["openai", "anthropic", "openai-compatible"]),
  memorizerModel: z.string().trim().regex(/\S/u),
  reasoningEffort: ReasoningEffortSchema,
  baseUrl: z
    .url({ protocol: /^https?$/ })
    .regex(new RegExp(httpUrlPattern, "u"))
    .meta({ format: "uri", pattern: httpUrlPattern })
    .optional(),
  apiKey: z.string().trim().regex(/\S/u).optional(),
  apiKeyEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  memoryScope: z.enum(["workspace", "session"]),
  maxDeltaChars: z.int().min(1),
  maxActiveLines: z.int().min(1),
  maxActiveBytes: z.int().min(1),
  maxVerificationRetries: z.int().nonnegative(),
  maxImageBytes: z.int().min(1),
});
export const ArmConfigOverridesSchema = fields.partial();
export const ArmConfigSchema = ArmConfigOverridesSchema.transform(
  (config): z.infer<typeof fields> => ({
    enabled: config.enabled ?? true,
    memorizerProvider: config.memorizerProvider ?? "openai",
    memorizerModel: config.memorizerModel ?? "gpt-5.4-mini",
    reasoningEffort: config.reasoningEffort ?? "none",
    apiKeyEnv:
      config.apiKeyEnv ??
      (config.memorizerProvider === "anthropic"
        ? "ANTHROPIC_API_KEY"
        : "OPENAI_API_KEY"),
    memoryScope: config.memoryScope ?? "workspace",
    maxDeltaChars: config.maxDeltaChars ?? 6000,
    maxActiveLines: config.maxActiveLines ?? 300,
    maxActiveBytes: config.maxActiveBytes ?? 32768,
    maxVerificationRetries: config.maxVerificationRetries ?? 3,
    maxImageBytes: config.maxImageBytes ?? 3_500_000,
    ...(config.baseUrl === undefined ? {} : { baseUrl: config.baseUrl }),
    ...(config.apiKey === undefined ? {} : { apiKey: config.apiKey }),
  }),
);
export type ArmConfig = z.infer<typeof ArmConfigSchema>;
export type ArmConfigOverrides = z.infer<typeof ArmConfigOverridesSchema>;
