import { Buffer } from "node:buffer";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { structuredPatch } from "diff";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  AiSdkMemorizerRunner,
  type ArmConfig,
  ArmConfigSchema,
  ArmRuntime,
  asRecord,
  loadArmConfigOverrides,
  type MemorizerRunner,
  type NormalizedTrajectoryEntry,
  NormalizedTrajectoryEntrySchema,
  type ParsedMemoryDocument,
  resolveStateRoot,
  SemanticChangelog,
} from "@/index";
import {
  appendTrajectory,
  createTempWorkspace,
  createTestTrajectoryReader,
  type TempWorkspace,
} from "@/testing";

const sourceId = "transcript.jsonl";
const sessionId = "real-llm-e2e";
const testOptions = { timeout: 600_000 };
const orphanText = "Unconfirmed E2E placeholder";
type Event = Omit<NormalizedTrajectoryEntry, "unit">;

function pngChunk(kind: string, data: Buffer) {
  const payload = Buffer.concat([Buffer.from(kind, "ascii"), data]);
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(payload));
  return Buffer.concat([length, payload, checksum]);
}

function grayscalePng(
  width: number,
  height: number,
  pixel: (x: number, y: number) => number,
) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  const stride = width + 1;
  const samples = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) samples[y * stride + x + 1] = pixel(x, y);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(samples)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function cubeMark(x: number, y: number, enhanced: boolean): number {
  if (x < 25 || x >= 103 || y < 18 || y >= 110) return 248;
  if (x >= 88 || y < 33 || (y >= 56 && y < 71)) return 20;
  // 原图保留低对比度笔画，增强后显示完整符号。
  if (y >= 95) return enhanced ? 20 : 243;
  return 248;
}

function cubeNet(x: number, y: number): number {
  const column = Math.floor(x / 128);
  const row = Math.floor(y / 128);
  if (row !== 1 && column !== 1) return 255;
  const localX = x % 128;
  const localY = y % 128;
  if (localX < 2 || localX >= 126 || localY < 2 || localY >= 126) return 80;
  return row === 0 ? cubeMark(localX, localY, false) : 248;
}

function textEvent(role: Event["role"], text: string): Event {
  return { role, parts: [{ type: "text", text }] };
}

function semantic(document: ParsedMemoryDocument, id: string) {
  const block = document.semantics.find((entry) => entry.id === id);
  if (!block) throw new Error(`Missing semantic block: ${id}`);
  return block;
}

describe.skipIf(process.env.ARM_REAL_LLM_TEST !== "1")(
  "ARM Real-LLM End-to-End Scenarios",
  () => {
    const workspaces: TempWorkspace[] = [];
    const stateRoot = resolveStateRoot();
    let config: ArmConfig;

    beforeAll(async () => {
      const { memorizerProvider, memorizerModel, apiKey, apiKeyEnv, baseUrl } =
        ArmConfigSchema.parse(await loadArmConfigOverrides({ stateRoot }));
      config = ArmConfigSchema.parse({
        memorizerProvider,
        memorizerModel,
        apiKey,
        apiKeyEnv,
        baseUrl,
      });
      if (memorizerProvider === "openai-compatible" && !baseUrl)
        throw new Error("Set baseUrl in the ARM config for openai-compatible");
      if (!(apiKey ?? process.env[apiKeyEnv])?.trim())
        throw new Error(`Set ${apiKeyEnv} or apiKey for ARM_REAL_LLM_TEST=1`);
    });

    afterEach(async () => {
      for (const workspace of workspaces.splice(0)) await workspace.cleanup();
    });

    async function setup({ injectOrphan = false } = {}) {
      const workspace = await createTempWorkspace();
      workspaces.push(workspace);
      const sdk = new AiSdkMemorizerRunner(config);
      const reader = await createTestTrajectoryReader({
        workspaceRoot: workspace.workspaceRoot,
        records: [],
        normalize: (record, unit) =>
          NormalizedTrajectoryEntrySchema.parse({ ...asRecord(record), unit }),
      });
      const imageReads: string[] = [];
      let patchCount = 0;
      let orphanId: string | undefined;
      let receivedRejection = false;
      const runner: MemorizerRunner = {
        async runBatch(input, tools) {
          if (!tools) return sdk.runBatch(input, tools);
          if (orphanId !== undefined && !receivedRejection) {
            expect(input.messages.at(-1)).toMatchObject({
              role: "user",
              content: expect.stringContaining("UNGROUNDED_SEMANTIC_ENTRY"),
            });
            expect(input.messages.at(-1)?.content).toContain(orphanId);
            const committed = await workspace.vault.readSnapshot();
            expect(
              workspace.vault.parse(committed.activeContent).frontmatter,
            ).toMatchObject({ version: 0 });
            expect(committed.activeContent).not.toContain(orphanText);
            receivedRejection = true;
          }

          const result = await sdk.runBatch(input, {
            ...tools,
            async read_file(args) {
              const output = await tools.read_file(args);
              if (output.type === "image")
                imageReads.push(path.basename(args.path));
              return output;
            },
            apply_patch(operation) {
              const output = tools.apply_patch(operation);
              if (operation.mode === "patch") patchCount++;
              return output;
            },
          });

          if (injectOrphan && orphanId === undefined) {
            // 在模型编辑结束后加入无来源的暂存段落，由真实提交门禁发出反馈。
            const staged = await tools.read_file({ path: ".arm/memories.md" });
            if (staged.type !== "text")
              throw new Error("Expected staged Markdown");
            const original = `${staged.text.replace(/^\d+: /gmu, "")}\n`;
            const ids = workspace.vault
              .parse(original)
              .semantics.map(({ id }) => Number(id.slice(1)));
            orphanId = `s${1 + Math.max(0, ...ids)}`;
            const candidate = `${original}\n${orphanText} ^${orphanId}\n`;
            await tools.apply_patch({
              targetFile: "memories.md",
              mode: "patch",
              hunks: structuredPatch(
                "memories.md",
                "memories.md",
                original,
                candidate,
              ).hunks,
            });
          }
          return result;
        },
      };

      const runtime = await ArmRuntime.create({
        workspaceRoot: workspace.workspaceRoot,
        stateRoot: path.join(workspace.workspaceRoot, "state-root"),
        config,
        runner,
      });
      runtime.registerReader(reader);
      let unit = 0;
      let version = 0;
      return {
        workspaceRoot: workspace.workspaceRoot,
        imageReads,
        get receivedRejection() {
          return receivedRejection;
        },
        async memorize(events: readonly Event[]) {
          await appendTrajectory(
            reader.filename,
            events.map((event) => `${JSON.stringify(event)}\n`).join(""),
          );
          unit += events.length;
          const previousPatches = patchCount;
          await runtime.notifyTrajectory(sourceId);
          await runtime.drain(270_000);
          expect(patchCount).toBeGreaterThan(previousPatches);
          version++;
          expect(await runtime.status()).toMatchObject({
            committedVersion: version,
            busy: false,
            cursors: { [sourceId]: { completedUnit: unit } },
          });
          const memory = workspace.vault.parse(
            await readFile(runtime.vault.activeFilename, "utf8"),
          );
          expect(memory.frontmatter.version).toBe(version);
          expect(await runtime.verify()).toMatchObject({
            valid: true,
            errors: [],
          });
          const batch = (await runtime.telemetry())
            .filter(({ event }) => event === "batch")
            .at(-1);
          expect(batch).toMatchObject({
            outcome: "ok",
            verificationPassCount: 1,
          });
          expect(batch?.tokens.input).toBeGreaterThan(0);
          const delta = await runtime.pullDelta("e2e", sessionId);
          expect(delta).toContain(
            `<!-- arm:delta:start version=${version} -->`,
          );
          expect(await runtime.pullDelta("e2e", sessionId)).toBeNull();
          return { memory, delta, batch };
        },
        changelog: new SemanticChangelog(runtime.store.directory),
      };
    }

    it("revises the cube-net finding", testOptions, async () => {
      const scenario = await setup();
      await writeFile(
        path.join(scenario.workspaceRoot, "puzzle_01.png"),
        grayscalePng(512, 384, cubeNet),
      );
      await writeFile(
        path.join(scenario.workspaceRoot, "crop_1.png"),
        grayscalePng(128, 128, (x, y) => cubeMark(x, y, false)),
      );
      const initial = await scenario.memorize([
        {
          role: "user",
          parts: [
            {
              type: "text",
              text: "The marked face of this cube net sets the folding orientation. Please use the full image to locate the face and compare it with the crop before relying on a reading of the mark.",
            },
            { type: "image_path", path: "puzzle_01.png" },
          ],
        },
        {
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              name: "crop",
              callId: "crop-1",
              input: '{"file":"puzzle_01.png","face":"top"}',
            },
          ],
        },
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              name: "crop",
              callId: "crop-1",
              output: "Low-contrast crop of the marked face",
            },
            { type: "image_path", path: "crop_1.png" },
          ],
        },
        textEvent(
          "assistant",
          "The provisional reading of the top symbol is an F-like glyph.",
        ),
      ]);
      expect(scenario.imageReads).toContain("puzzle_01.png");
      expect(scenario.imageReads).toContain("crop_1.png");
      const provisionalCandidates = initial.memory.semantics.filter(
        (entry) => entry.status === "active" && /\bF\b/u.test(entry.text),
      );
      if (!provisionalCandidates.length)
        throw new Error(
          `Missing active provisional F claim in initial semantics: ${JSON.stringify(initial.memory.semantics)}`,
        );
      for (const candidate of provisionalCandidates)
        expect(initial.delta).toContain(candidate.text);
      const provisionalIds = new Set(
        provisionalCandidates.map((candidate) => candidate.id),
      );

      scenario.imageReads.length = 0;
      await writeFile(
        path.join(scenario.workspaceRoot, "crop_3.png"),
        grayscalePng(128, 128, (x, y) => cubeMark(x, y, true)),
      );
      const revised = await scenario.memorize([
        textEvent(
          "user",
          [
            "The first identification was provisional. Inspect the higher-contrast crop of the same marked face, including the bottom of the mark. Count the horizontal strokes and locate the vertical stem before identifying the letter and its orientation.",
            "Record the image observation in an Episodic entry that embeds crop_3.png and cites the trajectory message carrying that crop. Link the revised Semantic finding to that Episodic entry.",
            `When the new crop changes the identification, revise the existing provisional Semantic paragraph(s) ${[...provisionalIds].join(", ")} in the same patch. Put ~~ around the old claim itself and preserve the source links and block IDs.`,
          ].join(" "),
        ),
        {
          role: "tool",
          parts: [
            {
              type: "tool_result",
              name: "crop",
              output: "High-contrast crop of the same top face",
            },
            { type: "image_path", path: "crop_3.png" },
          ],
        },
      ]);
      expect(scenario.imageReads).toContain("crop_3.png");
      const oldClaim = provisionalCandidates
        .map(({ id }) => semantic(revised.memory, id))
        .find(
          (entry) =>
            entry.status === "superseded" || entry.status === "contradicted",
        );
      if (!oldClaim)
        throw new Error(
          `Expected one of [${[...provisionalIds].join(", ")}] to be superseded or contradicted: ${JSON.stringify(revised.memory.semantics)}`,
        );
      expect(oldClaim.text).toMatch(/\bF\b/u);
      const identification = revised.memory.semantics.find(
        (entry) =>
          !provisionalIds.has(entry.id) &&
          entry.status === "active" &&
          (/Ǝ|\bE\b.*(?:mirror|revers|backward|flipp)|(?:mirror|revers|backward|flipp).*\bE\b/iu.test(
            entry.text,
          ) ||
            (/\bE\b/iu.test(entry.text) &&
              /\b(?:three|3) horizontal (?:strokes|bars|lines)\b/iu.test(
                entry.text,
              ) &&
              /\bvertical (?:stem|stroke|bar|line)\b[^.;]*\bright\b|\bright\b[^.;]*\bvertical (?:stem|stroke|bar|line)\b/iu.test(
                entry.text,
              ))),
      );
      if (!identification)
        throw new Error(
          `Missing revised E/reversed-E active semantic claim: ${JSON.stringify(revised.memory.semantics)}`,
        );
      expect(identification.status).toBe("active");
      const linkedEvidence = revised.memory.episodics.some(
        (block) =>
          block.trajectoryRefs.some(
            ({ source, startUnit, endUnit }) =>
              source === sourceId &&
              startUnit <= 6 &&
              (endUnit ?? startUnit) >= 6,
          ) &&
          block.wikilinks.some(({ target }) => target === "crop_3.png") &&
          identification.wikilinks.some(
            ({ target }) => target === `#^${block.id}`,
          ),
      );
      expect(linkedEvidence).toBe(true);
      expect(revised.delta).toContain(identification.text);
      expect(revised.delta).toContain(oldClaim.text);
    });

    it("propagates the new sync time", testOptions, async () => {
      const scenario = await setup();
      const initial = await scenario.memorize([
        textEvent(
          "user",
          "My standing preference is to hold our daily sync at 9:00 AM.",
        ),
        textEvent("assistant", "Understood. Your daily sync is at 9:00 AM."),
      ]);
      const morning = initial.memory.semantics.find(
        (entry) =>
          entry.status === "active" &&
          /\b9(?::00)?\s*a\.?m\.?|\b09:00/iu.test(entry.text),
      );
      if (!morning)
        throw new Error(
          `Missing active 9:00 AM claim in initial semantics: ${JSON.stringify(initial.memory.semantics)}`,
        );
      expect(morning.status).toBe("active");
      expect(initial.delta).toContain(morning.text);

      const revised = await scenario.memorize([
        textEvent(
          "user",
          "Starting today, my preferred daily sync time is 3:00 PM. This permanently replaces the 9:00 AM time.",
        ),
        textEvent("assistant", "Understood. The daily sync moves to 3:00 PM."),
      ]);
      const prior = semantic(revised.memory, morning.id);
      expect(prior.status).toBe("superseded");
      expect(prior.text).toMatch(/\b9(?::00)?\s*a\.?m\.?|\b09:00/iu);
      const current = revised.memory.semantics.find(
        (entry) =>
          entry.id !== morning.id &&
          entry.status === "active" &&
          /\b3(?::00)?\s*p\.?m\.?|\b15:00/iu.test(entry.text),
      );
      if (!current)
        throw new Error(
          `Missing active 3:00 PM claim in revised semantics: ${JSON.stringify(revised.memory.semantics)}`,
        );
      expect(current.status).toBe("active");
      expect((await scenario.changelog.read()).at(-1)).toEqual({
        version: 2,
        changes: expect.arrayContaining([
          expect.objectContaining({
            id: morning.id,
            previousStatus: "active",
            status: "superseded",
          }),
          expect.objectContaining({ id: current.id, status: "active" }),
        ]),
      });
      expect(revised.delta).toContain(prior.text);
      expect(revised.delta).toContain(current.text);
    });

    it("commits a verified repair", testOptions, async () => {
      const scenario = await setup({ injectOrphan: true });
      const result = await scenario.memorize([
        textEvent(
          "user",
          "For all project status reports I prefer a concise weekly summary on Friday.",
        ),
      ]);
      expect(scenario.receivedRejection).toBe(true);
      expect(result.batch?.verificationRejectCount).toBeGreaterThan(0);
      expect(result.batch?.retryCount).toBeGreaterThan(0);
      expect(result.memory.markdown).not.toContain(orphanText);
      expect(result.memory.semantics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            status: "active",
            text: expect.stringMatching(/Friday/iu),
          }),
        ]),
      );
      expect(result.delta).toMatch(/Friday/iu);
    });
  },
);
