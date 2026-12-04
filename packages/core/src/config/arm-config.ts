import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { readOptionalText, writeTextAtomic } from "@/fs/fs-utils";

export const ReasoningEffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "default",
]);
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;

const fields = z.strictObject({
  enabled: z.boolean(),
  memorizerProvider: z.enum(["openai", "anthropic", "openai-compatible"]),
  memorizerModel: z.string().trim().min(1),
  // 默认关闭/最低推理思考以加速后台记忆生成并降低 token 成本。
  reasoningEffort: ReasoningEffortSchema,
  baseUrl: z.url({ protocol: /^https?$/ }).optional(),
  apiKey: z.string().trim().min(1).optional(),
  apiKeyEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
  memoryScope: z.enum(["workspace", "session"]),
  maxDeltaChars: z.int().positive(),
  maxActiveLines: z.int().positive(),
  maxActiveBytes: z.int().positive(),
  maxVerificationRetries: z.int().nonnegative(),
  maxImageBytes: z.int().positive(),
});
export const ArmConfigOverridesSchema = fields.partial();

export const ArmConfigSchema = ArmConfigOverridesSchema.transform(
  (config): z.infer<typeof fields> => ({
    enabled: config.enabled ?? true,
    memorizerProvider: config.memorizerProvider ?? "openai",
    memorizerModel: config.memorizerModel ?? "gpt-5.4-mini",
    reasoningEffort: config.reasoningEffort ?? "none",
    apiKeyEnv: config.apiKeyEnv ?? "OPENAI_API_KEY",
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

export function resolveStateRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.ARM_STATE_DIR || path.join(homedir(), ".arm"));
}

type ConfigTarget = { workspaceRoot: string } | { stateRoot?: string };

function configFilename(target: ConfigTarget): string {
  const directory =
    "workspaceRoot" in target
      ? path.join(target.workspaceRoot, ".arm")
      : (target.stateRoot ?? resolveStateRoot());
  return path.join(directory, "config.json");
}

export async function loadArmConfigOverrides(
  target: ConfigTarget,
): Promise<ArmConfigOverrides> {
  const content = await readOptionalText(configFilename(target));
  if (content === undefined) return {};
  return ArmConfigOverridesSchema.parse(JSON.parse(content));
}

export async function loadArmConfig(
  workspaceRoot: string,
  stateRoot = resolveStateRoot(),
): Promise<ArmConfig> {
  const global = await loadArmConfigOverrides({ stateRoot });
  const workspace = await loadArmConfigOverrides({ workspaceRoot });
  return ArmConfigSchema.parse({ ...global, ...workspace });
}

export async function saveArmConfig(
  target: ConfigTarget,
  config: ArmConfigOverrides,
): Promise<void> {
  const validated = ArmConfigOverridesSchema.parse(config);
  await writeTextAtomic(
    configFilename(target),
    `${JSON.stringify(validated, null, 2)}\n`,
  );
}
