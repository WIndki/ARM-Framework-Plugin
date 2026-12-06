import { expect, it } from "vitest";
import {
  normalizeMessageBlocks,
  normalizeStandardMessageRecord,
} from "@/trajectory/message-normalizer";

it.each(["YQ%3D%3D", "%59Q%20%09%0A%3D%3D"])(
  "decodes the percent-encoded image payload %s",
  (payload) => {
    const image_url = `data:image/png;base64,${payload}`;
    expect(
      normalizeMessageBlocks([{ type: "input_image", image_url }]),
    ).toEqual([{ type: "image_base64", mimeType: "image/png", data: "YQ==" }]);
  },
);

it.each([
  "YQ%",
  "YQ%GG",
  "YQ%FF",
  "YQ=",
  "Y===",
  "YQ=_",
  "YR==",
  "YQ%0B==",
  "",
  "%20",
])("keeps malformed image payload %s out of image_base64 parts", (payload) => {
  const url = `data:image/png;base64,${payload}`;
  expect(
    normalizeMessageBlocks([{ type: "image_url", image_url: { url } }]),
  ).toEqual([{ type: "image_path", path: url }]);
});

it("preserves decoded image content from both Responses and Chat Completions data URLs", () => {
  const data =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jXioAAAAASUVORK5CYII=";
  const url = `data:image/png;base64,${data}`;
  expect(
    normalizeStandardMessageRecord(
      {
        role: "user",
        content: [
          { type: "input_image", image_url: url },
          { type: "image_url", image_url: { url } },
        ],
      },
      1,
    ),
  ).toEqual({
    role: "user",
    parts: [
      { type: "image_base64", mimeType: "image/png", data },
      { type: "image_base64", mimeType: "image/png", data },
    ],
  });
});

it("normalizes nested message text, images and paired tool records", () => {
  const message = {
    role: "assistant",
    content: [
      { type: "output_text", text: "Checking the diagram" },
      { type: "image_url", image_url: { url: "diagram.png" } },
      {
        type: "tool_use",
        id: "call-1",
        name: "read_file",
        input: { path: "diagram.png" },
      },
      {
        type: "tool_result",
        tool_use_id: "call-1",
        name: "read_file",
        content: "Image missing",
        is_error: true,
      },
      { type: "reasoning", text: "internal" },
    ],
  };
  expect(normalizeStandardMessageRecord({ message }, 1)).toEqual({
    role: "assistant",
    parts: [
      { type: "text", text: "Checking the diagram" },
      { type: "image_path", path: "diagram.png" },
      {
        type: "tool_call",
        name: "read_file",
        callId: "call-1",
        input: '{"path":"diagram.png"}',
      },
      {
        type: "tool_result",
        name: "read_file",
        callId: "call-1",
        output: "Image missing",
        isError: true,
      },
    ],
  });
  expect(
    normalizeStandardMessageRecord(
      { message: { ...message, role: "unknown" } },
      2,
    ),
  ).toBeNull();
});
