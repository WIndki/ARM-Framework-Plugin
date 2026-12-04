import type { JsonlLineNormalizer } from "@windki/arm-core";
import { asRecord, normalizeMessageBlocks } from "@windki/arm-core";

export const ClaudeJsonlNormalizer: JsonlLineNormalizer = (value) => {
  const record = asRecord(value);
  if (!record) return null;
  const message = asRecord(record.message) ?? record;
  const role = message.role ?? record.role;
  if (
    role !== "user" &&
    role !== "assistant" &&
    role !== "tool" &&
    role !== "system"
  )
    return null;
  const normalized = normalizeMessageBlocks(
    message.content ?? record.content ?? record.text,
  );
  return normalized.length === 0 ? null : { role, parts: normalized };
};
