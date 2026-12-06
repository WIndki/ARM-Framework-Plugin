import { Buffer } from "node:buffer";
import type { MultimodalPart } from "@/types/domain";
import { asRecord } from "@/types/domain";
import type { JsonlLineNormalizer } from "./jsonl-reader";

function jsonText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value ?? "");
}

function nonempty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeBase64Payload(payload: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(payload);
  } catch (cause) {
    if (cause instanceof URIError) return undefined;
    throw cause;
  }
  const normalized = decoded.replace(/[\t\n\f\r ]+/gu, "");
  if (
    normalized &&
    Buffer.from(normalized, "base64").toString("base64") === normalized
  )
    return normalized;
  return undefined;
}

export const normalizeStandardMessageRecord: JsonlLineNormalizer = (value) => {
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
  const parts = normalizeMessageBlocks(
    message.content ?? message.text ?? record.content ?? record.text,
  );
  return parts.length ? { role, parts } : null;
};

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
      const data = nonempty(source?.data);
      if (source?.type === "base64" && data) {
        parts.push({
          type: "image_base64",
          data,
          mimeType: nonempty(source.media_type) ?? "image/png",
        });
        continue;
      }
      const url =
        nonempty(image?.url) ??
        nonempty(block.image_url) ??
        nonempty(block.url);
      const inline = url?.match(/^data:(image\/[\w.+-]+);base64,(.+)$/isu);
      const decoded = inline?.[2] && normalizeBase64Payload(inline[2]);
      if (inline?.[1] && decoded) {
        parts.push({
          type: "image_base64",
          mimeType: inline[1].toLowerCase(),
          data: decoded,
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
              : url;
      const mimeType = nonempty(block.mimeType);
      if (target)
        parts.push({
          type: "image_path",
          path: target,
          ...(mimeType && { mimeType }),
        });
    } else if (
      ["tool_use", "tool_call", "function_call", "custom_tool_call"].includes(
        String(block.type),
      )
    ) {
      const callId = nonempty(block.id) ?? nonempty(block.call_id);
      parts.push({
        type: "tool_call",
        name: nonempty(block.name) ?? "tool",
        input: jsonText(block.input ?? block.arguments),
        ...(callId && { callId }),
      });
    } else if (
      [
        "tool_result",
        "function_call_output",
        "custom_tool_call_output",
      ].includes(String(block.type))
    ) {
      const callId = nonempty(block.tool_use_id) ?? nonempty(block.call_id);
      const isError = block.is_error ?? block.isError;
      parts.push({
        type: "tool_result",
        name: nonempty(block.name) ?? "tool",
        output: jsonText(block.output ?? block.content),
        ...(callId && { callId }),
        ...(typeof isError === "boolean" && { isError }),
      });
    }
  }
  return parts;
}
