import type {
  JsonlLineNormalizer,
  NormalizedTrajectoryEntry,
} from "@windki/arm-core";
import { asRecord, normalizeMessageBlocks } from "@windki/arm-core";

function normalizeResponseItem(
  item: Record<string, unknown>,
): Omit<NormalizedTrajectoryEntry, "unit"> | null {
  const payload = asRecord(item.payload) ?? item;
  const role = payload.role;
  const parts = normalizeMessageBlocks(payload.content);
  const type = payload.type;
  if (type === "function_call" || type === "custom_tool_call") {
    const name = typeof payload.name === "string" ? payload.name : "function";
    const input =
      typeof payload.input === "string"
        ? payload.input
        : typeof payload.arguments === "string"
          ? payload.arguments
          : JSON.stringify(payload.input ?? payload.arguments ?? {});
    parts.push({
      type: "tool_call",
      name,
      input,
      ...(typeof payload.call_id === "string" && { callId: payload.call_id }),
    });
  }
  if (type === "function_call_output" || type === "custom_tool_call_output") {
    const output =
      typeof payload.output === "string"
        ? payload.output
        : JSON.stringify(payload.output ?? "");
    parts.push({
      type: "tool_result",
      name: typeof payload.name === "string" ? payload.name : "function",
      output,
      ...(typeof payload.call_id === "string" && { callId: payload.call_id }),
    });
  }
  if (parts.length === 0) return null;
  const normalizedRole =
    type === "function_call_output" || type === "custom_tool_call_output"
      ? "tool"
      : type === "function_call" || type === "custom_tool_call"
        ? "assistant"
        : role === "developer"
          ? "system"
          : role;
  if (
    normalizedRole !== "user" &&
    normalizedRole !== "assistant" &&
    normalizedRole !== "tool" &&
    normalizedRole !== "system"
  )
    return null;
  return { role: normalizedRole, parts };
}

export const CodexJsonlNormalizer: JsonlLineNormalizer = (value) => {
  const item = asRecord(value);
  if (!item) return null;
  if (item.type === "response_item") return normalizeResponseItem(item);
  if (
    item.type === "function_call" ||
    item.type === "function_call_output" ||
    item.type === "custom_tool_call" ||
    item.type === "custom_tool_call_output"
  )
    return normalizeResponseItem(item);
  const role = item.role;
  const parts = normalizeMessageBlocks(item.content ?? item.parts ?? item.text);
  if (
    parts.length === 0 ||
    (role !== "user" &&
      role !== "assistant" &&
      role !== "tool" &&
      role !== "system" &&
      role !== "developer")
  )
    return null;
  return { role: role === "developer" ? "system" : role, parts };
};
