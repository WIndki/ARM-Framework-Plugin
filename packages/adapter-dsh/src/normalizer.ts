import type { JsonlLineNormalizer } from "@windki/arm-core";
import { asRecord, normalizeMessageBlocks } from "@windki/arm-core";

function extractContent(
  record: Record<string, unknown>,
  message?: Record<string, unknown>,
) {
  const content =
    message?.content ?? record.content ?? record.output ?? record.text;
  if (!Array.isArray(content)) return normalizeMessageBlocks(content);
  return normalizeMessageBlocks(
    content.map((item: unknown) => {
      const block = asRecord(item);
      if (block?.type === "tool-call") return { ...block, type: "tool_call" };
      const attachment =
        block?.type === "image" ? asRecord(block.attachment) : undefined;
      if (!attachment) return item;
      const { path, url, data, mediaType, id, name, attachmentId } = attachment;
      if (typeof path === "string" && path)
        return { type: "image", path, mimeType: mediaType };
      if (typeof url === "string" && url)
        return { type: "image", url, mimeType: mediaType };
      if (
        typeof data === "string" &&
        data &&
        typeof mediaType === "string" &&
        mediaType
      )
        return {
          type: "image",
          source: { type: "base64", data, media_type: mediaType },
        };
      const identifier = [attachmentId, id].find(
        (value) => typeof value === "string" && value,
      );
      const label = [name, identifier]
        .filter((value) => typeof value === "string" && value)
        .join(" · ");
      return {
        type: "text",
        text: label ? `[Image attachment: ${label}]` : "[Image attachment]",
      };
    }),
  );
}

export const DshJsonlNormalizer: JsonlLineNormalizer = (value) => {
  const input = asRecord(value);
  if (!input) return null;
  const eventType = typeof input.type === "string" ? input.type : undefined;
  const data = asRecord(input.data) ?? input;
  const message = asRecord(data.message);

  // DSH v4 事件流包含大量控制面与调试事件，仅提炼真实对话与工具结果。
  if (eventType !== undefined) {
    if (eventType === "user/message") {
      const parts = extractContent(data, message);
      return parts.length === 0 ? null : { role: "user", parts };
    }
    if (eventType === "assistant/message") {
      const parts = extractContent(data, message);
      return parts.length === 0 ? null : { role: "assistant", parts };
    }
    if (eventType === "tool/result") {
      const parts = extractContent(data, message);
      return parts.length === 0 ? null : { role: "tool", parts };
    }
    return null;
  }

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
  const parts = extractContent(data, message);
  return parts.length === 0 ? null : { role, parts };
};
