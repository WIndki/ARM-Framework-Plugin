import type { JsonlLineNormalizer } from "@arm/core";
import { asRecord, normalizeMessageBlocks } from "@arm/core";

export const DshJsonlNormalizer: JsonlLineNormalizer = (value) => {
  const input = asRecord(value);
  if (!input) return null;
  const data = asRecord(input.data) ?? input;
  const message = asRecord(data.message);
  const roleValue = data.role ?? message?.role ?? data.type;
  const role =
    typeof roleValue === "string" && roleValue.includes("/")
      ? roleValue.slice(0, roleValue.indexOf("/"))
      : roleValue;
  if (
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "system"
  )
    return null;
  const parts = normalizeMessageBlocks(
    message?.content ?? data.content ?? data.text,
  );
  return parts.length === 0 ? null : { role, parts };
};
