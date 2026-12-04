import type { MultimodalPart } from "@/types/domain";

export type UnknownRecord = Record<string, unknown>;

export function asRecord(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function jsonText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}

export function normalizeMessageBlocks(value: unknown): MultimodalPart[] {
  if (typeof value === "string")
    return value ? [{ type: "text", text: value }] : [];
  if (!Array.isArray(value)) return [];
  const parts: MultimodalPart[] = [];
  for (const item of value) {
    const block = asRecord(item);
    if (!block) continue;
    if (
      ["text", "input_text", "output_text"].includes(String(block.type)) &&
      typeof block.text === "string"
    ) {
      if (block.text) parts.push({ type: "text", text: block.text });
    } else if (
      ["image", "input_image", "image_path", "image_url"].includes(
        String(block.type),
      )
    ) {
      const source = asRecord(block.source);
      const image = asRecord(block.image_url);
      if (source?.type === "base64" && typeof source.data === "string") {
        parts.push({
          type: "image_base64",
          data: source.data,
          mimeType:
            typeof source.media_type === "string"
              ? source.media_type
              : "image/png",
        });
        continue;
      }
      const target =
        typeof block.path === "string"
          ? block.path
          : typeof block.image_path === "string"
            ? block.image_path
            : typeof source?.path === "string"
              ? source.path
              : typeof image?.url === "string"
                ? image.url
                : typeof block.image_url === "string"
                  ? block.image_url
                  : undefined;
      if (target)
        parts.push({
          type: "image_path",
          path: target,
          ...(typeof block.mimeType === "string"
            ? { mimeType: block.mimeType }
            : {}),
        });
    } else if (
      ["tool_use", "tool_call", "function_call", "custom_tool_call"].includes(
        String(block.type),
      )
    ) {
      parts.push({
        type: "tool_call",
        name: typeof block.name === "string" ? block.name : "tool",
        input: jsonText(block.input ?? block.arguments),
        ...(typeof block.id === "string"
          ? { callId: block.id }
          : typeof block.call_id === "string"
            ? { callId: block.call_id }
            : {}),
      });
    } else if (
      [
        "tool_result",
        "function_call_output",
        "custom_tool_call_output",
      ].includes(String(block.type))
    ) {
      parts.push({
        type: "tool_result",
        name: typeof block.name === "string" ? block.name : "tool",
        output: jsonText(block.output ?? block.content),
        ...(typeof block.tool_use_id === "string"
          ? { callId: block.tool_use_id }
          : typeof block.call_id === "string"
            ? { callId: block.call_id }
            : {}),
        ...(typeof block.is_error === "boolean"
          ? { isError: block.is_error }
          : {}),
      });
    }
  }
  return parts;
}
