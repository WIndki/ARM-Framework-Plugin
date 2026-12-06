import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import {
  createMemorizerTools,
  ProvenanceVerifier,
  StagedMemoryTransaction,
  stripArmDeltaBlocks,
} from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { expect, it } from "vitest";
import { HermesSqliteTrajectoryReader } from "@/reader";
import { python } from "./python";

const exec = promisify(execFile);

it("reads real Hermes rows, validates range bounds and verifies Episodic provenance", async () => {
  const workspace = await createTempWorkspace();
  const dbPath = path.join(workspace.workspaceRoot, "state.db");
  const writer = new DatabaseSync(dbPath);
  writer.exec(
    "CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT)",
  );
  const insert = writer.prepare(
    "INSERT INTO messages (session_id, role, content) VALUES (?, ?, ?)",
  );
  insert.run(
    "s1",
    "user",
    "<!-- arm:delta:start version=1 -->Injected memory<!-- arm:delta:end -->first",
  );
  insert.run("s1", "assistant", "second");
  const reader = new HermesSqliteTrajectoryReader({ dbPath, sessionId: "s1" });
  try {
    const slice = await reader.readSince(0);
    expect(slice.entries.map((entry) => entry.unit)).toEqual([1, 2]);
    expect(slice.entries.flatMap(stripArmDeltaBlocks)).toEqual([
      { unit: 1, role: "user", parts: [{ type: "text", text: "first" }] },
      { unit: 2, role: "assistant", parts: [{ type: "text", text: "second" }] },
    ]);
    expect(
      (await reader.readSince(1)).entries.map((entry) => entry.unit),
    ).toEqual([2]);
    await expect(
      reader.validateRef({ source: reader.sourceId, startUnit: 1 }),
    ).resolves.toEqual({ valid: true });
    await expect(
      reader.validateRef({ source: reader.sourceId, startUnit: 1, endUnit: 3 }),
    ).resolves.toMatchObject({ valid: false });
    await expect(
      reader.validateRef({ source: "state.db#session:other", startUnit: 1 }),
    ).resolves.toMatchObject({ valid: false });
    insert.run("s1", "developer", "ignored");
    expect((await reader.readSince(2)).latestUnit).toBe(3);
    await expect(reader.readSince(4)).rejects.toThrow(RangeError);
    const numbered = '2: {"role":"assistant","content":"second"}';
    expect(await reader.readTextRange(2, 2, Buffer.byteLength(numbered))).toBe(
      numbered,
    );
    await workspace.vault.initialize();
    const committed = await workspace.vault.readSnapshot();
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(workspace.vault, committed),
      maxImageBytes: 100,
      readers: [reader],
    });
    await expect(
      tools.grep({ path: reader.sourceId, pattern: "second" }),
    ).resolves.toEqual([
      {
        path: reader.sourceId,
        line: 2,
        text: '{"role":"assistant","content":"second"}',
      },
    ]);
    const staged = {
      ...committed,
      activeContent: committed.activeContent.replace(
        "## Episodic\n",
        [
          "## Episodic",
          "",
          "A Hermes fact (state.db#session:s1:msg:1) ^e1",
          "",
        ].join("\n"),
      ),
    };
    const result = await new ProvenanceVerifier(workspace.vault).verify(
      committed,
      staged,
      [reader],
    );
    expect(result).toMatchObject({ valid: true });
    insert.run("s1", "assistant", null);
    expect(await reader.readSince(3)).toEqual({ entries: [], latestUnit: 4 });
    insert.run("s1", "user", '\0json:[{"type":"text","text":"structured"}]');
    insert.run("s1", "assistant", '\0json:{"type":"text","text":"block"}');
    insert.run("s1", "user", '{"type":"tool_call","name":"lookup","input":{}}');
    insert.run("s1", "user", '{"status":"done"}');
    insert.run(
      "s1",
      "user",
      '\0json:[{"type":"text","text":"diagram"},{"type":"image_path","path":"diagram.png"}]',
    );
    expect(await reader.readSince(4)).toEqual({
      entries: [
        {
          unit: 5,
          role: "user",
          parts: [{ type: "text", text: "structured" }],
        },
        {
          unit: 6,
          role: "assistant",
          parts: [{ type: "text", text: "block" }],
        },
        {
          unit: 7,
          role: "user",
          parts: [
            {
              type: "text",
              text: '{"type":"tool_call","name":"lookup","input":{}}',
            },
          ],
        },
        {
          unit: 8,
          role: "user",
          parts: [{ type: "text", text: '{"status":"done"}' }],
        },
        {
          unit: 9,
          role: "user",
          parts: [
            { type: "text", text: "diagram" },
            { type: "image_path", path: "diagram.png" },
          ],
        },
      ],
      latestUnit: 9,
    });
    expect(await reader.readTextRange(5, 5, 1024)).toBe(
      '5: {"role":"user","content":[{"type":"text","text":"structured"}]}',
    );
    expect(
      () => new HermesSqliteTrajectoryReader({ dbPath, sessionId: "s.1" }),
    ).toThrow();
  } finally {
    reader.close();
    writer.close();
    await workspace.cleanup();
  }
}, 20_000);

it("greps across sparse SQLite message IDs using indexed row lookups", async () => {
  const workspace = await createTempWorkspace();
  const dbPath = path.join(workspace.workspaceRoot, "state.db");
  const writer = new DatabaseSync(dbPath);
  let reads = 0;
  class CountingReader extends HermesSqliteTrajectoryReader {
    override readTextRange(start: number, end: number, maxBytes: number) {
      reads++;
      return super.readTextRange(start, end, maxBytes);
    }
  }
  const reader = new CountingReader({ dbPath, sessionId: "s1" });
  try {
    writer.exec(
      "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT)",
    );
    const insert = writer.prepare("INSERT INTO messages VALUES (?, ?, ?, ?)");
    insert.run(1, "other", "user", "not this session");
    insert.run(10_000_001, "s1", "user", "find this message");
    await workspace.vault.initialize();
    const tools = createMemorizerTools({
      workspaceRoot: workspace.workspaceRoot,
      transaction: new StagedMemoryTransaction(
        workspace.vault,
        await workspace.vault.readSnapshot(),
      ),
      maxImageBytes: 100,
      readers: [reader],
    });
    expect(
      await tools.grep({ path: reader.sourceId, pattern: "find this" }),
    ).toEqual([
      {
        path: reader.sourceId,
        line: 10_000_001,
        text: '{"role":"user","content":"find this message"}',
      },
    ]);
    expect(reads).toBeLessThanOrEqual(2);
  } finally {
    reader.close();
    writer.close();
    await workspace.cleanup();
  }
});

it("reads tool-only turns and tool metadata from the Hermes SQLite schema", async () => {
  const workspace = await createTempWorkspace();
  const dbPath = path.join(workspace.workspaceRoot, "state.db");
  const writer = new DatabaseSync(dbPath);
  const reader = new HermesSqliteTrajectoryReader({ dbPath, sessionId: "s1" });
  try {
    writer.exec(
      "CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, tool_call_id TEXT, tool_name TEXT)",
    );
    const insert = writer.prepare(
      "INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const calls = JSON.stringify([
      {
        id: "call-1",
        type: "function",
        function: { name: "read", arguments: '{"path":"diagram.png"}' },
      },
    ]);
    insert.run(1, "s1", "assistant", null, calls, null, null);
    insert.run(2, "s1", "tool", "done", null, "call-1", "read");
    expect(await reader.readSince(0)).toEqual({
      latestUnit: 2,
      entries: [
        {
          unit: 1,
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              callId: "call-1",
              name: "read",
              input: '{"path":"diagram.png"}',
            },
          ],
        },
        {
          unit: 2,
          role: "tool",
          parts: [
            {
              type: "tool_result",
              callId: "call-1",
              name: "read",
              output: "done",
            },
          ],
        },
      ],
    });
    const callRow = {
      role: "assistant",
      content: null,
      tool_calls: calls,
      tool_call_id: null,
      tool_name: null,
    };
    const resultRow = {
      role: "tool",
      content: "done",
      tool_calls: null,
      tool_call_id: "call-1",
      tool_name: "read",
    };
    expect(await reader.readTextRange(1, 2, 1024)).toBe(
      `1: ${JSON.stringify(callRow)}\n2: ${JSON.stringify(resultRow)}`,
    );
  } finally {
    reader.close();
    writer.close();
    await workspace.cleanup();
  }
});

it.skipIf(!python)(
  "runs the Python provider unittest suite",
  async () => {
    if (!python) throw new Error("Python unavailable");
    await exec(
      python,
      [
        "-B",
        "-m",
        "unittest",
        "discover",
        "-s",
        import.meta.dirname,
        "-p",
        "test_*.py",
      ],
      { windowsHide: true },
    );
  },
  60_000,
);
