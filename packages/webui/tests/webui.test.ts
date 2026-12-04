import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { request as httpRequest } from "node:http";
import path from "node:path";
import {
  ArmDaemon,
  ObsidianVault,
  SemanticChangelog,
  TelemetryCollector,
} from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { ArmWebUiServer } from "@windki/arm-webui";
import { expect, it } from "vitest";

it("serves the local explorer, masks config, reads runtime data and confines image assets", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const memoryDirectory = path.join(workspace.workspaceRoot, ".arm");
  const stateDirectory = path.join(memoryDirectory, ".state");
  const temporary = await mkdtemp(
    path.join(path.dirname(workspace.workspaceRoot), "arm-webui-outside-"),
  );
  const previousKey = process.env.WEBUI_TEST_KEY;
  process.env.WEBUI_TEST_KEY = "environment-secret";
  await mkdir(stateDirectory, { recursive: true });
  await writeFile(
    path.join(memoryDirectory, "config.json"),
    JSON.stringify({ apiKey: "workspace-secret", enabled: false }),
  );
  await writeFile(
    path.join(memoryDirectory, "memories.md"),
    [
      "---",
      "version: 0",
      "status: active",
      "trajectory: transcript.jsonl",
      "---",
      "",
      "## Episodic",
      "",
      "A meeting occurred (transcript.jsonl:L1) ![[image.png]] ^e1",
      "",
      "## Semantic",
      "",
      "The meeting was useful （来源：[[#^e1]]） ^s1",
    ].join("\n"),
  );
  await writeFile(
    path.join(memoryDirectory, "memories_001.md"),
    [
      "---",
      "version: 0",
      "status: archived",
      "trajectory: transcript.jsonl",
      "---",
      "",
      "## Episodic",
      "",
      "Old event (transcript.jsonl:L1) ^e1",
      "",
      "## Semantic",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(workspace.workspaceRoot, "image.png"),
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/8WQAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await writeFile(
    path.join(workspace.workspaceRoot, "transcript.jsonl"),
    `${JSON.stringify({ role: "user", text: "source" })}\n`,
  );
  await new SemanticChangelog(stateDirectory).append({
    version: 1,
    changes: [
      { id: "s1", status: "active", text: "The meeting was useful ^s1" },
    ],
  });
  await new TelemetryCollector(stateDirectory).append("batch", {
    sourceId: "transcript.jsonl",
  });
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot,
    port: 0,
  });
  try {
    const base = await server.start();
    expect(server.port).toBeGreaterThan(0);
    const page = await fetch(base);
    expect(page.status).toBe(200);
    const pageHtml = await page.text();
    expect(pageHtml).toContain("<title>ARM Memory</title>");
    expect(pageHtml).toContain('name="arm-workspace"');
    expect(page.headers.get("content-security-policy")).toBe(
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'",
    );
    const script = pageHtml.match(/src="(\/assets\/[^"\s]+\.js)"/u)?.[1];
    const stylesheet = pageHtml.match(/href="(\/assets\/[^"\s]+\.css)"/u)?.[1];
    if (!script || !stylesheet)
      throw new Error("Missing Vite production assets");
    for (const [filename, contentType] of [
      [script, "text/javascript; charset=utf-8"],
      [stylesheet, "text/css; charset=utf-8"],
    ] as const) {
      const asset = await fetch(new URL(filename, base));
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toBe(contentType);
      expect(asset.headers.get("cache-control")).toBe("no-store");
      expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await asset.text()).not.toHaveLength(0);
    }
    const invalidHostStatus = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(base, {
        headers: { host: "example.invalid:" + server.port },
      });
      request.on("response", (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on("error", reject);
      request.end();
    });
    expect(invalidHostStatus).toBe(400);
    expect((await fetch(base + "/assets/missing.js")).status).toBe(404);
    expect((await fetch(base + "/assets/%2e%2e%2findex.html")).status).toBe(
      400,
    );
    expect((await fetch(base + "/assets%5Cindex.html")).status).toBe(400);
    expect((await fetch(base + "/unknown")).status).toBe(404);
    expect((await fetch(base + "/api/unknown")).status).toBe(404);
    const query = new URLSearchParams({ workspace: workspace.workspaceRoot });
    const configResponse = await fetch(`${base}/api/config?${query}`);
    const config = await configResponse.json();
    expect(config).toMatchObject({
      hasApiKey: true,
      workspace: { hasApiKey: true, apiKeyPreview: "••••••••" },
    });
    expect(JSON.stringify(config)).not.toContain("workspace-secret");
    const globalSave = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "global",
        overrides: {
          enabled: false,
          apiKeyEnv: "WEBUI_TEST_KEY",
          apiKey: "global-secret",
        },
      }),
    });
    expect(globalSave.status).toBe(200);
    const globalConfig = JSON.parse(
      await readFile(path.join(stateRoot, "config.json"), "utf8"),
    );
    expect(globalConfig).toMatchObject({
      enabled: false,
      apiKeyEnv: "WEBUI_TEST_KEY",
      apiKey: "global-secret",
    });
    const maskedGlobal = await fetch(`${base}/api/config?${query}`);
    const maskedGlobalText = await maskedGlobal.text();
    expect(maskedGlobalText).not.toContain("global-secret");
    const clearGlobal = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "global",
        overrides: {},
        clearApiKey: true,
      }),
    });
    expect(clearGlobal.status).toBe(200);
    expect(
      await readFile(path.join(stateRoot, "config.json"), "utf8"),
    ).not.toContain("global-secret");
    const replaceGlobalKey = await fetch(base + "/api/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "global",
        overrides: { apiKey: "clear-me" },
      }),
    });
    expect(replaceGlobalKey.status).toBe(200);
    const emptyApiKey = await fetch(base + "/api/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "global",
        overrides: { apiKey: "" },
        clearApiKey: true,
      }),
    });
    expect(emptyApiKey.status).toBe(200);
    expect(
      JSON.parse(await readFile(path.join(stateRoot, "config.json"), "utf8")),
    ).not.toHaveProperty("apiKey");
    const saved = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "workspace",
        workspaceRoot: workspace.workspaceRoot,
        overrides: {
          enabled: false,
          reasoningEffort: "low",
          maxDeltaChars: 1234,
          baseUrl: "http://127.0.0.1:1/v1",
        },
      }),
    });
    expect(saved.status).toBe(200);
    const clearBaseUrl = await fetch(base + "/api/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "workspace",
        workspaceRoot: workspace.workspaceRoot,
        overrides: { baseUrl: "" },
        clearKeys: ["maxDeltaChars"],
      }),
    });
    expect(clearBaseUrl.status).toBe(200);
    const workspaceConfig = JSON.parse(
      await readFile(path.join(memoryDirectory, "config.json"), "utf8"),
    );
    expect(workspaceConfig).not.toHaveProperty("baseUrl");
    expect(workspaceConfig).not.toHaveProperty("maxDeltaChars");
    const inherited = await fetch(base + "/api/config");
    expect(await inherited.json()).toMatchObject({
      effective: { maxDeltaChars: 6000, reasoningEffort: "low" },
    });
    await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "workspace",
        workspaceRoot: workspace.workspaceRoot,
        overrides: {},
        clearApiKey: true,
      }),
    });
    expect(
      await readFile(path.join(memoryDirectory, "config.json"), "utf8"),
    ).not.toContain("workspace-secret");
    const connection = await fetch(`${base}/api/config/test-connection`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceRoot: workspace.workspaceRoot,
        overrides: {
          apiKey: "private-key",
          memorizerProvider: "openai-compatible",
          baseUrl: "http://127.0.0.1:1/v1",
        },
        timeoutMs: 500,
      }),
    });
    const connectionResult = (await connection.json()) as {
      readonly ok: boolean;
      readonly message: string;
    };
    expect(connectionResult.ok).toBe(false);
    expect(JSON.stringify(connectionResult)).not.toContain("private-key");
    const invalidQuery = await fetch(
      `${base}/api/config?${new URLSearchParams({ workspace: workspace.workspaceRoot, unexpected: "value" })}`,
    );
    expect(invalidQuery.status).toBe(400);
    const invalidBody = await fetch(`${base}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceRoot: workspace.workspaceRoot,
        unexpected: true,
      }),
    });
    expect(invalidBody.status).toBe(400);
    const missingKeyResponse = await fetch(
      `${base}/api/config/test-connection`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceRoot: workspace.workspaceRoot,
          overrides: { apiKeyEnv: "ARM_WEBUI_TEST_MISSING_KEY" },
          timeoutMs: 500,
        }),
      },
    );
    expect(await missingKeyResponse.json()).toMatchObject({
      ok: false,
      message: expect.stringContaining("Missing API key"),
    });
    const missingBaseUrl = await fetch(base + "/api/config/test-connection", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceRoot: path.join(workspace.workspaceRoot, "no-base-config"),
        overrides: {
          memorizerProvider: "openai-compatible",
          apiKey: "secret-value",
        },
      }),
    });
    const missingBaseUrlResult = await missingBaseUrl.json();
    expect(missingBaseUrlResult).toMatchObject({
      ok: false,
      message: "baseUrl is required for openai-compatible",
    });
    expect(JSON.stringify(missingBaseUrlResult)).not.toContain("secret-value");
    const memory = await fetch(`${base}/api/memory?${query}`);
    expect(await memory.json()).toMatchObject({
      document: { episodics: [{ id: "e1" }], semantics: [{ id: "s1" }] },
      archives: ["memories_001.md"],
    });
    expect(
      (await fetch(`${base}/api/memory/archive/memories_001.md?${query}`))
        .status,
    ).toBe(200);
    expect((await fetch(`${base}/api/changelog?${query}`)).status).toBe(200);
    expect((await fetch(`${base}/api/status?${query}`)).status).toBe(200);
    expect((await fetch(`${base}/api/telemetry?${query}`)).status).toBe(200);
    const verify = await fetch(`${base}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceRoot: workspace.workspaceRoot }),
    });
    expect(verify.status).toBe(200);
    const drain = await fetch(`${base}/api/drain`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        workspaceRoot: workspace.workspaceRoot,
        timeoutMs: 1000,
      }),
    });
    expect(drain.status).toBe(200);
    const asset = await fetch(
      `${base}/api/asset?${new URLSearchParams({ workspace: workspace.workspaceRoot, path: "image.png" })}`,
    );
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe("image/png");
    const image = Buffer.from(await asset.arrayBuffer());
    await mkdir(path.join(workspace.workspaceRoot, "assets"), {
      recursive: true,
    });
    await writeFile(
      path.join(workspace.workspaceRoot, "assets", "crop.png"),
      image,
    );
    const bareAsset = await fetch(base + "/api/asset?path=crop.png");
    expect(bareAsset.status).toBe(200);
    expect(Buffer.from(await bareAsset.arrayBuffer())).toEqual(image);
    for (const pathValue of [
      "../image.png",
      ".git/config.png",
      ".state/x.png",
      "config.json",
      "transcript.jsonl",
    ]) {
      const response = await fetch(
        `${base}/api/asset?${new URLSearchParams({ workspace: workspace.workspaceRoot, path: pathValue })}`,
      );
      expect([400, 403]).toContain(response.status);
    }
    const secret = await fetch(
      `${base}/api/asset?${new URLSearchParams({ workspace: workspace.workspaceRoot, path: path.join(temporary, "escape.png") })}`,
    );
    expect(secret.status).toBe(403);
    const missingAsset = await fetch(base + "/api/asset?path=absent.png");
    expect(missingAsset.status).toBe(404);
    const outsideFile = path.join(temporary, "outside.png");
    await writeFile(outsideFile, image);
    const outsideLink = path.join(workspace.workspaceRoot, "outside-assets");
    await symlink(
      temporary,
      outsideLink,
      process.platform === "win32" ? "junction" : "dir",
    );
    expect((await lstat(outsideLink)).isSymbolicLink()).toBe(true);
    const symlinkAsset = await fetch(
      base + "/api/asset?path=outside-assets%2Foutside.png",
    );
    expect(symlinkAsset.status).toBe(403);
  } finally {
    await Promise.all([server.close(), server.close()]);
    expect(server.port).toBe(0);
    if (previousKey === undefined) delete process.env.WEBUI_TEST_KEY;
    else process.env.WEBUI_TEST_KEY = previousKey;
    await workspace.cleanup();
    await rm(temporary, { recursive: true, force: true });
  }
});

it("requires sessions for session-scoped operations and keeps offline status read-only", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const configDirectory = path.join(workspace.workspaceRoot, ".arm");
  await mkdir(configDirectory, { recursive: true });
  await writeFile(
    path.join(configDirectory, "config.json"),
    JSON.stringify({ memoryScope: "session" }),
  );
  const vault = new ObsidianVault({
    workspaceRoot: workspace.workspaceRoot,
    memoryScope: "session",
    sessionId: "session-1",
  });
  await vault.initialize();
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/8WQAAAAASUVORK5CYII=",
    "base64",
  );
  await writeFile(path.join(vault.memoryDirectory, "session.png"), image);
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot,
    port: 0,
  });
  const daemon = new ArmDaemon(stateRoot);
  try {
    const base = await server.start();
    for (const route of ["memory", "changelog", "status", "telemetry"]) {
      const url = new URL("/api/" + route, base);
      expect((await fetch(url)).status).toBe(400);
      url.searchParams.set("session", "session-1");
      expect((await fetch(url)).status).toBe(200);
    }
    const sessionAsset = await fetch(
      base + "/api/asset?path=session.png&session=session-1",
    );
    expect(sessionAsset.status).toBe(200);
    expect(Buffer.from(await sessionAsset.arrayBuffer())).toEqual(image);
    for (const route of ["verify", "drain"]) {
      const response = await fetch(base + "/api/" + route, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceRoot: workspace.workspaceRoot,
          sessionId: "session-1",
          ...(route === "drain" ? { timeoutMs: 500 } : {}),
        }),
      });
      expect(response.status).toBe(200);
      const missing = await fetch(base + "/api/" + route, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceRoot: workspace.workspaceRoot }),
      });
      expect(missing.status).toBe(400);
    }
    const freshWorkspace = path.join(workspace.workspaceRoot, "uninitialized");
    await mkdir(freshWorkspace);
    const freshQuery = "workspace=" + encodeURIComponent(freshWorkspace);
    expect((await fetch(base + "/api/memory?" + freshQuery)).status).toBe(404);
    const freshStatus = await fetch(base + "/api/status?" + freshQuery);
    expect(freshStatus.status).toBe(200);
    expect(await freshStatus.json()).toMatchObject({
      enabled: true,
      busy: false,
      committedVersion: 0,
      cursors: {},
      syncCursors: {},
      diagnostics: {
        daemonRunning: false,
        hookEventsSeen: 0,
        hint: expect.stringContaining("No host hook events received yet"),
      },
    });
    await expect(
      lstat(path.join(freshWorkspace, ".arm")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
    await daemon.start();
    expect((await fetch(base + "/api/status")).status).toBe(400);
    const onlineStatus = await fetch(base + "/api/status?" + freshQuery);
    expect(onlineStatus.status).toBe(200);
    expect(await onlineStatus.json()).toMatchObject({
      committedVersion: 0,
      diagnostics: { daemonRunning: true, hookEventsSeen: 0 },
    });
    await expect(
      lstat(path.join(freshWorkspace, ".arm")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await server.close();
    await daemon.stop();
    await workspace.cleanup();
  }
});

it("tests unsaved settings in their selected scope without writing configuration", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const configDirectory = path.join(workspace.workspaceRoot, ".arm");
  const workspaceConfig = path.join(configDirectory, "config.json");
  const globalConfig = path.join(stateRoot, "config.json");
  const global = JSON.stringify({
    memorizerProvider: "openai-compatible",
    baseUrl: "http://127.0.0.1:1",
  });
  const local = JSON.stringify({ memorizerProvider: "anthropic" });
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot,
    port: 0,
  });
  try {
    await mkdir(stateRoot, { recursive: true });
    await mkdir(configDirectory, { recursive: true });
    await writeFile(globalConfig, global);
    await writeFile(workspaceConfig, local);
    const url = new URL("/api/config/test-connection", await server.start());
    const request = async (
      scope: "global" | "workspace",
      clearKeys: string[],
    ) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          scope,
          clearKeys,
          overrides: { apiKeyEnv: "ARM_WEBUI_TEST_MISSING_KEY" },
        }),
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    expect(await request("global", ["baseUrl"])).toMatchObject({
      ok: false,
      provider: "openai-compatible",
      message: "baseUrl is required for openai-compatible",
    });
    expect(await request("workspace", ["memorizerProvider"])).toMatchObject({
      ok: false,
      provider: "openai-compatible",
      message: expect.stringContaining("Missing API key"),
    });
    expect(await readFile(globalConfig, "utf8")).toBe(global);
    expect(await readFile(workspaceConfig, "utf8")).toBe(local);
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});
