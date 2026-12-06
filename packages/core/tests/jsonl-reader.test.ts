import { Buffer } from "node:buffer";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { stripArmDeltaBlocks } from "@/runtime/delta-synchronizer";
import { JsonlTrajectoryReader } from "@/trajectory/jsonl-reader";
import type { NormalizedTrajectoryEntry } from "@/types/domain";

const root = path.resolve(
  import.meta.dirname,
  "../../../.tmp",
  "trajectory-tests",
);
const workspaces: string[] = [];

async function createLog(initialContent: string) {
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(path.join(root, "log-"));
  workspaces.push(directory);
  const filename = path.join(directory, "transcript.jsonl");
  await writeFile(filename, initialContent, "utf8");
  const normalizer = (
    record: unknown,
  ): Omit<NormalizedTrajectoryEntry, "unit"> => {
    const value = record as { role: "user" | "assistant"; text: string };
    return { role: value.role, parts: [{ type: "text", text: value.text }] };
  };
  return {
    filename,
    reader: new JsonlTrajectoryReader("transcript.jsonl", filename, normalizer),
  };
}

afterEach(async () => {
  await Promise.all(
    workspaces
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
  await rm(root, { recursive: true, force: true });
});

describe("JsonlTrajectoryReader", () => {
  it("reads complete UTF-8 text ranges with CRLF and a byte limit", async () => {
    const first = JSON.stringify({ role: "user", text: "你好" });
    const second = JSON.stringify({ role: "assistant", text: "next" });
    const { reader } = await createLog(`${first}\r\n${second}\n{"partial":`);
    await expect(reader.readTextRange(1, 1)).resolves.toBe(`1: ${first}`);
    await expect(reader.readTextRange(2, 4)).resolves.toBe(`2: ${second}`);
    await expect(reader.readTextRange(3, 4)).resolves.toBe("");
    await expect(reader.readTextRange(2, 1)).rejects.toThrow(RangeError);
    await expect(reader.readTextRange(1, 1, 16)).rejects.toThrow(
      "Trajectory text exceeds byte limit",
    );
  });

  it("tracks physical lines and UTF-8 byte offsets across incomplete appended lines", async () => {
    const first = `${JSON.stringify({ role: "user", text: "你好" })}\r\n`;
    const second = `${JSON.stringify({
      role: "assistant",
      text: "<!-- arm:delta:start version=1 -->ignored<!-- arm:delta:end -->",
    })}\n`;
    const incomplete = JSON.stringify({
      role: "user",
      text: "completed later",
    }).slice(0, -1);
    const { filename, reader } = await createLog(first + second + incomplete);

    const initial = await reader.readSince(0, 0);
    expect(initial.entries).toHaveLength(2);
    expect(initial.entries[0]).toMatchObject({
      unit: 1,
      parts: [{ type: "text", text: "你好" }],
    });
    expect(initial.latestUnit).toBe(2);
    expect(initial.nextByteOffset).toBe(Buffer.byteLength(first + second));
    expect(await reader.getLatestUnit()).toBe(2);

    await appendFile(filename, "}\n", "utf8");
    const appended = await reader.readSince(
      initial.latestUnit,
      initial.nextByteOffset,
    );
    expect(appended.entries).toMatchObject([
      { unit: 3, parts: [{ type: "text", text: "completed later" }] },
    ]);
    expect(appended.latestUnit).toBe(3);
    expect(appended.nextByteOffset).toBe(
      Buffer.byteLength(`${first}${second}${incomplete}}\n`),
    );
  });

  it("preserves native units for central delta stripping and validates references", async () => {
    const line = `${JSON.stringify({
      role: "assistant",
      text: "<!-- arm:delta:start -->context<!-- arm:delta:end -->",
    })}\n`;
    const { reader } = await createLog(line);
    const result = await reader.readSince(0);
    expect(result.entries).toHaveLength(1);
    expect(result.entries.flatMap(stripArmDeltaBlocks)).toEqual([]);
    expect(result.latestUnit).toBe(1);
    expect(
      await reader.validateRef({ source: "transcript.jsonl", startUnit: 1 }),
    ).toEqual({ valid: true });
    expect(
      await reader.validateRef({ source: "other.jsonl", startUnit: 1 }),
    ).toMatchObject({ valid: false });
    expect(
      await reader.validateRef({ source: "transcript.jsonl", startUnit: 2 }),
    ).toMatchObject({ valid: false });
    await expect(reader.readSince(3)).rejects.toThrow(RangeError);
  });

  it("rejects a byte cursor that is not at a complete physical line boundary", async () => {
    const { reader } = await createLog(
      `${JSON.stringify({ role: "user", text: "x" })}\n`,
    );
    await expect(reader.readSince(1, 1)).rejects.toThrow(RangeError);
  });

  it("reads records spanning multiple chunks and resets its checkpoint after truncation", async () => {
    const text = "x".repeat(70_000);
    const firstLine = `${JSON.stringify({ role: "user", text })}\n`;
    const secondLine = `${JSON.stringify({ role: "assistant", text: "later" })}\n`;
    const { filename, reader } = await createLog(firstLine + secondLine);
    const result = await reader.readSince(0, 0);
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]?.parts[0]).toMatchObject({ type: "text", text });
    expect(await reader.getLatestUnit()).toBe(2);
    await writeFile(filename, firstLine, "utf8");
    expect(await reader.getLatestUnit()).toBe(1);
  });
});
