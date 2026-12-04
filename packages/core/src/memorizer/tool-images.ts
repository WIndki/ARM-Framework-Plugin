import type { ImagePart, ModelMessage } from "ai";

export function attachToolImages(
  messages: readonly ModelMessage[],
  images: ReadonlyMap<string, ImagePart>,
): ModelMessage[] {
  if (!images.size) return [...messages];
  // 兼容接口的 tool 消息只携带文本，图像随下一条 user 消息传递。
  return messages.flatMap((message): ModelMessage[] => {
    if (message.role !== "tool") return [message];
    const content = message.content.flatMap((part) => {
      if (part.type !== "tool-result") return [];
      const image = images.get(part.toolCallId);
      return image ? [image] : [];
    });
    return content.length ? [message, { role: "user", content }] : [message];
  });
}
