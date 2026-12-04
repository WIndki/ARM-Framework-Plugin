import {
  ArmConfigSchema,
  JsonlTrajectoryReader,
  ObsidianVault,
  ProvenanceVerifier,
  StagedMemoryTransaction,
  VerificationErrorCodeSchema,
} from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { describe, expect, it } from "vitest";

describe("@windki/arm-core exports", () => {
  it("exposes deterministic modules and testing helpers", async () => {
    const workspace = await createTempWorkspace();
    try {
      expect(ArmConfigSchema.parse({}).enabled).toBe(true);
      expect(workspace.vault).toBeInstanceOf(ObsidianVault);
      expect(JsonlTrajectoryReader).toBeTypeOf("function");
      expect(ProvenanceVerifier).toBeTypeOf("function");
      expect(StagedMemoryTransaction).toBeTypeOf("function");
      expect(
        VerificationErrorCodeSchema.safeParse("SEMANTIC_MUTATION_FORBIDDEN")
          .success,
      ).toBe(true);
    } finally {
      await workspace.cleanup();
    }
  });
});
