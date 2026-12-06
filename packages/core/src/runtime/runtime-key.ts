import type { ArmConfig } from "@/config/arm-config";
import { normalizedPath } from "@/fs/fs-utils";

export function runtimeKey(
  workspaceRoot: string,
  scope: ArmConfig["memoryScope"],
  sessionId?: string,
): string {
  if (scope === "session" && !sessionId)
    throw new RangeError("sessionId is required for session-scoped memory");
  return JSON.stringify([
    normalizedPath(workspaceRoot),
    scope,
    scope === "session" ? sessionId : null,
  ]);
}
