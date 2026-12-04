import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ArmConfigSchema,
  loadArmConfig,
  resolveStateRoot,
  saveArmConfig,
} from "@/config/arm-config";
import type { TempWorkspace } from "@/testing";
import { createTempWorkspace } from "@/testing";

describe("ArmConfigSchema", () => {
  it("fills every documented default and rejects invalid values", () => {
    expect(ArmConfigSchema.parse({})).toEqual({
      enabled: true,
      memorizerProvider: "openai",
      memorizerModel: "gpt-5.4-mini",
      reasoningEffort: "none",
      apiKeyEnv: "OPENAI_API_KEY",
      memoryScope: "workspace",
      maxDeltaChars: 6000,
      maxActiveLines: 300,
      maxActiveBytes: 32768,
      maxVerificationRetries: 3,
      maxImageBytes: 3_500_000,
    });
    expect(
      ArmConfigSchema.parse({ reasoningEffort: "low" }).reasoningEffort,
    ).toBe("low");
    expect(
      ArmConfigSchema.parse({ reasoningEffort: "default" }).reasoningEffort,
    ).toBe("default");
    expect(() => ArmConfigSchema.parse({ reasoningEffort: "turbo" })).toThrow();
    expect(() => ArmConfigSchema.parse({ maxDeltaChars: 0 })).toThrow();
    expect(() => ArmConfigSchema.parse({ provider: "other" })).toThrow();
    expect(() => ArmConfigSchema.parse({ apiKeyEnv: "BAD-ENV" })).toThrow();
    expect(() =>
      ArmConfigSchema.parse({ baseUrl: "file:///etc/passwd" }),
    ).toThrow();
  });

  it("merges global and workspace configuration and atomically saves overrides", async () => {
    const workspace = await createTempWorkspace();
    const stateRoot = path.join(workspace.workspaceRoot, "global-state");
    try {
      await saveArmConfig(
        { stateRoot },
        {
          memorizerProvider: "anthropic",
          memorizerModel: "claude-sonnet",
          apiKey: "global-secret",
          maxActiveLines: 280,
        },
      );
      await saveArmConfig(
        { workspaceRoot: workspace.workspaceRoot },
        {
          memoryScope: "session",
          maxActiveLines: 140,
          apiKeyEnv: "ARM_TEST_KEY",
        },
      );

      const config = await loadArmConfig(workspace.workspaceRoot, stateRoot);
      expect(config).toMatchObject({
        memorizerProvider: "anthropic",
        memorizerModel: "claude-sonnet",
        apiKey: "global-secret",
        memoryScope: "session",
        maxActiveLines: 140,
        apiKeyEnv: "ARM_TEST_KEY",
      });
      const saved = JSON.parse(
        await readFile(
          path.join(workspace.workspaceRoot, ".arm", "config.json"),
          "utf8",
        ),
      ) as Record<string, unknown>;
      expect(saved).toEqual({
        memoryScope: "session",
        maxActiveLines: 140,
        apiKeyEnv: "ARM_TEST_KEY",
      });
      expect(
        await readFile(
          path.join(workspace.workspaceRoot, ".arm", "config.json"),
          "utf8",
        ),
      ).not.toContain("global-secret");
    } finally {
      await workspace.cleanup();
    }
  });

  it("uses ARM_STATE_DIR when resolving the global state directory", () => {
    expect(resolveStateRoot({ ARM_STATE_DIR: "./agent-state" })).toBe(
      path.resolve("./agent-state"),
    );
  });

  it("fails fast for malformed saved configuration", async () => {
    const workspace = await createTempWorkspace();
    try {
      await workspace.vault.initialize();
      const filename = path.join(
        workspace.workspaceRoot,
        ".arm",
        "config.json",
      );
      await writeFile(filename, JSON.stringify({ maxDeltaChars: 0 }), "utf8");
      await expect(
        loadArmConfig(
          workspace.workspaceRoot,
          path.join(workspace.workspaceRoot, "missing-state"),
        ),
      ).rejects.toThrow();
    } finally {
      await workspace.cleanup();
    }
  });
});

describe("temp workspace helper", () => {
  let workspace: TempWorkspace | undefined;
  afterEach(async () => {
    await workspace?.cleanup();
    workspace = undefined;
  });

  it("creates isolated session memory paths", async () => {
    workspace = await createTempWorkspace({
      memoryScope: "session",
      sessionId: "session_1",
    });
    expect(workspace.vault.memoryDirectory).toBe(
      path.join(workspace.workspaceRoot, ".arm", "sessions", "session_1"),
    );
    await expect(
      createTempWorkspace({ memoryScope: "session", sessionId: "../escape" }),
    ).rejects.toThrow();
  });
});
