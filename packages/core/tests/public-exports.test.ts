import path from "node:path";
import {
  ArmConfigSchema,
  JsonlTrajectoryReader,
  ObsidianVault,
  ProvenanceVerifier,
  parseMemoryDocument,
  resolveHostTarget,
  StagedMemoryTransaction,
  type VerificationErrorCode,
  VerificationErrorCodeSchema,
} from "@windki/arm-core";
import {
  type VerificationErrorCode as ContractErrorCode,
  VerificationErrorCodeSchema as ContractErrorCodeSchema,
  MemoryBlockSchema,
  ParsedMemoryDocumentSchema,
  ParsedTrajectoryRefSchema,
  ParsedWikilinkSchema,
} from "@windki/arm-core/contracts";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { describe, expect, it } from "vitest";

describe("@windki/arm-core exports", () => {
  it("exposes deterministic modules and testing helpers", async () => {
    const workspace = await createTempWorkspace();
    try {
      expect(ArmConfigSchema.parse({}).enabled).toBe(true);
      expect(workspace.vault).toBeInstanceOf(ObsidianVault);
      const hermesHome = path.join(workspace.workspaceRoot, "hermes");
      expect(
        await resolveHostTarget("hermes", {
          workspaceRoot: workspace.workspaceRoot,
          hermesHome,
        }),
      ).toMatchObject({
        filename: path.join(hermesHome, "plugins", "arm-memory", "__init__.py"),
        scope: "user",
      });
      expect(JsonlTrajectoryReader).toBeTypeOf("function");
      expect(ProvenanceVerifier).toBeTypeOf("function");
      expect(StagedMemoryTransaction).toBeTypeOf("function");
      const code: VerificationErrorCode & ContractErrorCode =
        "SEMANTIC_MUTATION_FORBIDDEN";
      expect(VerificationErrorCodeSchema.parse(code)).toBe(code);
      expect(ContractErrorCodeSchema).toBe(VerificationErrorCodeSchema);
      await workspace.vault.initialize();
      const parsed = parseMemoryDocument(
        await workspace.vault.readActiveContent(),
      );
      expect(ParsedMemoryDocumentSchema.parse(parsed)).toEqual(parsed);
      expect(
        ParsedTrajectoryRefSchema.parse({
          source: "transcript.jsonl",
          startUnit: 1,
        }),
      ).toEqual({ source: "transcript.jsonl", startUnit: 1 });
      const link = ParsedWikilinkSchema.parse({ embed: false, target: "#^e1" });
      expect(
        MemoryBlockSchema.parse({
          id: "s1",
          text: "Cited",
          trajectoryRefs: [],
          wikilinks: [link],
        }).wikilinks,
      ).toEqual([link]);
    } finally {
      await workspace.cleanup();
    }
  });
});
