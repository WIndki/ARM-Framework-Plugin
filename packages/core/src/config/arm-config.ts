import { homedir } from "node:os";
import path from "node:path";
import { readOptionalText, writeTextAtomic } from "@/fs/fs-utils";
import {
  type ArmConfig,
  type ArmConfigOverrides,
  ArmConfigOverridesSchema,
  ArmConfigSchema,
} from "./arm-config-schema";

export {
  type ArmConfig,
  type ArmConfigOverrides,
  ArmConfigOverridesSchema,
  ArmConfigSchema,
  type ReasoningEffort,
  ReasoningEffortSchema,
} from "./arm-config-schema";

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
  overrides?: ArmConfigOverrides,
): Promise<ArmConfig> {
  const global = await loadArmConfigOverrides({ stateRoot });
  const workspace = await loadArmConfigOverrides({ workspaceRoot });
  return ArmConfigSchema.parse({ ...global, ...workspace, ...overrides });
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
