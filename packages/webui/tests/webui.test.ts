import { spawn } from "node:child_process";
import { once } from "node:events";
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
import { fileURLToPath } from "node:url";
import {
  ArmDaemon,
  ArmDaemonClient,
  ObsidianVault,
  SemanticChangelog,
  StateStore,
  TelemetryCollector,
} from "@windki/arm-core";
import { createTempWorkspace } from "@windki/arm-core/testing";
import { ArmWebUiServer } from "@windki/arm-webui";
import { expect, it } from "vitest";
import {
  LocateBlockResponseSchema,
  ProvenanceResponseSchema,
  TelemetryResponseSchema,
} from "@/contracts";

it("resolves both directions of provenance across active memory and archives", async () => {
  const workspace = await createTempWorkspace();
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: path.join(workspace.workspaceRoot, "global-state"),
    port: 0,
  });
  try {
    const activeFile = "memories.md";
    const archiveFile = "memories_001.md";
    await workspace.vault.commitSnapshot({
      archives: {},
      activeContent: [
        "## Episodic",
        "",
        "Current observation ^e1",
        "",
        "## Semantic",
        "",
        "Current finding [[#^e1]] [[memories_001#^e1|prior observation]] ^s2",
        "",
        "Unavailable observations [[memories_001#^e99]] [[memories_999#^e1]] ^s3",
        "",
        "Another finding [[#^e1]] ^s4",
        "",
      ].join("\n"),
      createdArchive: {
        filename: archiveFile,
        content: [
          "## Episodic",
          "",
          "Prior observation ^e1",
          "",
          "## Semantic",
          "",
          "Prior finding [[#^e1]] ^s1",
          "",
        ].join("\n"),
      },
    });
    const base = await server.start();
    const url = new URL("/api/memory/provenance", base);
    function request(fileName: string, id: string) {
      url.search = new URLSearchParams({ fileName, id }).toString();
      return fetch(url);
    }
    async function links(fileName: string, id: string) {
      const response = await request(fileName, id);
      expect(response.status).toBe(200);
      const { incoming, outgoing } = ProvenanceResponseSchema.parse(
        await response.json(),
      );
      return {
        incoming: incoming.map(({ file, block }) => [file, block.id]),
        outgoing: outgoing.map(({ file, block }) => [file, block.id]),
      };
    }
    await expect(links(activeFile, "e1")).resolves.toEqual({
      incoming: [
        [activeFile, "s2"],
        [activeFile, "s4"],
      ],
      outgoing: [],
    });
    await expect(links(archiveFile, "e1")).resolves.toEqual({
      incoming: [
        [activeFile, "s2"],
        [archiveFile, "s1"],
      ],
      outgoing: [],
    });
    await expect(links(activeFile, "s2")).resolves.toEqual({
      incoming: [],
      outgoing: [
        [activeFile, "e1"],
        [archiveFile, "e1"],
      ],
    });
    await expect(links(activeFile, "s3")).resolves.toEqual({
      incoming: [],
      outgoing: [],
    });
    expect((await request(archiveFile, "e99")).status).toBe(404);
    expect((await request("memories_999.md", "e1")).status).toBe(404);
    expect((await request("../memories.md", "e1")).status).toBe(404);
    const locate = await fetch(`${base}/api/memory/locate?id=s1`);
    expect(locate.status).toBe(200);
    expect(LocateBlockResponseSchema.parse(await locate.json())).toMatchObject({
      file: archiveFile,
      block: { id: "s1" },
    });
    expect((await fetch(`${base}/api/memory/locate?id=s99`)).status).toBe(404);
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});

it("locates the newest archived copy and reads changed archive content across routes", async () => {
  const workspace = await createTempWorkspace();
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: path.join(workspace.workspaceRoot, "global-state"),
    port: 0,
  });
  const newest = "memories_002.md";
  const content = (text: string) =>
    [
      "## Episodic",
      "",
      "Observation ^e1",
      "",
      "## Semantic",
      "",
      text,
      "",
    ].join("\n");
  try {
    await workspace.vault.initialize();
    const latestPath = path.join(workspace.vault.memoryDirectory, newest);
    await writeFile(
      path.join(workspace.vault.memoryDirectory, "memories_001.md"),
      content("Earlier finding [[#^e1]] ^s1"),
    );
    await writeFile(latestPath, content("~~Prior finding~~ [[#^e1]] ^s1"));
    const base = await server.start();
    const locateUrl = new URL("/api/memory/locate?id=s1", base);
    const locate = await fetch(locateUrl);
    expect(locate.status).toBe(200);
    expect(LocateBlockResponseSchema.parse(await locate.json())).toMatchObject({
      file: newest,
      block: { id: "s1", status: "superseded" },
    });

    await writeFile(latestPath, content("~~Updated finding~~ [[#^e1]] ^s1"));
    const provenanceUrl = new URL("/api/memory/provenance", base);
    provenanceUrl.search = new URLSearchParams({
      fileName: newest,
      id: "e1",
    }).toString();
    const provenance = await fetch(provenanceUrl);
    expect(provenance.status).toBe(200);
    const { incoming } = ProvenanceResponseSchema.parse(
      await provenance.json(),
    );
    expect(incoming).toMatchObject([
      {
        file: newest,
        block: { id: "s1", text: expect.stringContaining("Updated finding") },
      },
    ]);

    await writeFile(
      workspace.vault.activeFilename,
      content("Current finding [[#^e1]] ^s1"),
    );
    const active = await fetch(locateUrl);
    expect(active.status).toBe(200);
    expect(LocateBlockResponseSchema.parse(await active.json())).toMatchObject({
      file: "memories.md",
      block: { id: "s1", status: "active" },
    });
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});

it.each([
  ["PUT", "/api/config"],
  ["POST", "/api/config/test-connection"],
])("returns readable baseUrl validation for %s %s", async (method, route) => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot,
    port: 0,
  });
  try {
    const response = await fetch(new URL(route, await server.start()), {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "global",
        overrides: { baseUrl: "invalid-address" },
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: expect.stringMatching(/^baseUrl: \S/u),
    });
    await expect(
      lstat(path.join(stateRoot, "config.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await server.close();
    await workspace.cleanup();
  }
});

it("drains an uninitialized workspace with and without the daemon without creating .arm", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot,
    port: 0,
  });
  const daemon = new ArmDaemon(stateRoot);
  try {
    const base = await server.start();
    async function drain() {
      const response = await fetch(`${base}/api/drain`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceRoot: workspace.workspaceRoot }),
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
      await expect(
        lstat(workspace.vault.memoryDirectory),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
    await drain();
    await daemon.start();
    await drain();
  } finally {
    await server.close();
    await daemon.stop();
    await workspace.cleanup();
  }
});

it("resolves relative workspace roots before sending requests to a daemon with a different cwd", async () => {
  const workspace = await createTempWorkspace();
  const stateRoot = path.join(workspace.workspaceRoot, "global-state");
  const workspaceRoot = path.relative(process.cwd(), workspace.workspaceRoot);
  const server = new ArmWebUiServer({
    workspaceRoot: path.join(stateRoot, "default-workspace"),
    stateRoot,
    port: 0,
  });
  try {
    await workspace.vault.initialize();
    const sourceId = "transcript.jsonl";
    await writeFile(
      path.join(workspace.workspaceRoot, sourceId),
      '{"role":"user","text":"Observed"}\n',
    );
    const state = new StateStore(
      path.join(workspace.vault.memoryDirectory, ".state"),
    );
    await state.transaction(async (current) => {
      current.cursors[sourceId] = { completedUnit: 0, scheduledUnit: 1 };
    });
    const base = await server.start();
    const query = new URLSearchParams({ workspace: workspaceRoot });
    const config = await fetch(`${base}/api/config?${query}`);
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      workspaceRoot: workspace.workspaceRoot,
    });
    const save = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "workspace",
        workspaceRoot,
        overrides: { apiKeyEnv: "ARM_WEBUI_TEST_MISSING_KEY" },
      }),
    });
    expect(save.status).toBe(200);
    const connection = await fetch(`${base}/api/config/test-connection`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceRoot }),
    });
    expect(connection.status).toBe(200);
    expect(await connection.json()).toMatchObject({
      ok: false,
      message: "Missing API key in ARM_WEBUI_TEST_MISSING_KEY",
    });
    const verify = await fetch(`${base}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceRoot }),
    });
    expect(verify.status).toBe(200);
    expect(await verify.json()).toMatchObject({ valid: true });
    const drain = () =>
      fetch(`${base}/api/drain`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceRoot, timeoutMs: 2000 }),
      });
    const conflict = {
      error: "Unfinished trajectories require notification: transcript.jsonl",
    };
    const offline = await drain();
    expect(offline.status).toBe(409);
    expect(await offline.json()).toEqual(conflict);

    await mkdir(stateRoot);
    const daemonScript = fileURLToPath(
      new URL("./daemon-process.mjs", import.meta.url),
    );
    const child = spawn(process.execPath, [daemonScript], {
      cwd: stateRoot,
      stdio: ["ignore", "inherit", "inherit", "ipc"],
    });
    const closed = new Promise<void>((resolve) =>
      child.once("close", () => resolve()),
    );
    try {
      const [message] = await once(child, "message", {
        signal: AbortSignal.timeout(5000),
      });
      expect(message).toBe("ready");
      const status = await fetch(`${base}/api/status?${query}`);
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({
        diagnostics: { daemonRunning: true },
        cursors: { [sourceId]: { completedUnit: 0, scheduledUnit: 1 } },
      });
      const online = await drain();
      expect(online.status).toBe(409);
      expect(await online.json()).toEqual(conflict);
    } finally {
      child.kill();
      await closed;
    }
  } finally {
    await server.close();
    await workspace.cleanup();
  }
}, 15_000);

it("filters batch telemetry before limiting the most recent records", async () => {
  const workspace = await createTempWorkspace();
  const server = new ArmWebUiServer({
    workspaceRoot: workspace.workspaceRoot,
    stateRoot: path.join(workspace.workspaceRoot, "global-state"),
    port: 0,
  });
  try {
    const directory = path.join(workspace.vault.memoryDirectory, ".state");
    await mkdir(directory, { recursive: true });
    const telemetry = new TelemetryCollector(directory);
    await telemetry.append("batch", { sourceId: "first.jsonl" });
    await telemetry.append("batch", { sourceId: "second.jsonl" });
    for (let index = 0; index < 202; index++)
      await telemetry.append(index % 2 === 0 ? "notify" : "pull");
    const url = new URL("/api/telemetry?limit=200", await server.start());
    const mixed = await fetch(url);
    expect(mixed.status).toBe(200);
    const mixedRecords = TelemetryResponseSchema.parse(await mixed.json());
    expect(mixedRecords).toHaveLength(200);
    expect(new Set(mixedRecords.map(({ event }) => event))).toEqual(
      new Set(["notify", "pull"]),
    );
    url.searchParams.set("event", "batch");
    const filtered = await fetch(url);
    expect(filtered.status).toBe(200);
    expect(
      TelemetryResponseSchema.parse(await filtered.json()).map(
        ({ event, sourceId }) => ({ event, sourceId }),
      ),
    ).toEqual([
      { event: "batch", sourceId: "first.jsonl" },
      { event: "batch", sourceId: "second.jsonl" },
    ]);
    url.searchParams.set("event", "invalid");
    expect((await fetch(url)).status).toBe(400);
  } finally {
    await server.close();
    await workspace.cleanup();
  }
}, 30_000);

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
    expect(pageHtml).not.toContain('name="arm-workspace"');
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
        headers: { host: `example.invalid:${server.port}` },
      });
      request.on("response", (response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      request.on("error", reject);
      request.end();
    });
    expect(invalidHostStatus).toBe(400);
    expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
    expect((await fetch(`${base}/assets/%2e%2e%2findex.html`)).status).toBe(
      400,
    );
    expect((await fetch(`${base}/assets%5Cindex.html`)).status).toBe(400);
    expect((await fetch(`${base}/unknown`)).status).toBe(404);
    expect((await fetch(`${base}/api/unknown`)).status).toBe(404);
    const query = new URLSearchParams({ workspace: workspace.workspaceRoot });
    const configResponse = await fetch(`${base}/api/config?${query}`);
    const config = await configResponse.json();
    expect(config).toMatchObject({
      hasApiKey: true,
      defaultWorkspace: workspace.workspaceRoot,
      workspaceRoot: workspace.workspaceRoot,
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
    const replaceGlobalKey = await fetch(`${base}/api/config`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "global",
        overrides: { apiKey: "clear-me" },
      }),
    });
    expect(replaceGlobalKey.status).toBe(200);
    const emptyApiKey = await fetch(`${base}/api/config`, {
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
    const clearBaseUrl = await fetch(`${base}/api/config`, {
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
    const inherited = await fetch(`${base}/api/config`);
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
    const missingBaseUrl = await fetch(`${base}/api/config/test-connection`, {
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
    expect((await fetch(`${base}/api/changelog?${query}&limit=1`)).status).toBe(
      200,
    );
    expect(
      await (await fetch(`${base}/api/changelog?${query}&limit=1`)).json(),
    ).toHaveLength(1);
    expect((await fetch(`${base}/api/status?${query}`)).status).toBe(200);
    expect((await fetch(`${base}/api/telemetry?${query}&limit=1`)).status).toBe(
      200,
    );
    expect(
      await (await fetch(`${base}/api/telemetry?${query}&limit=1`)).json(),
    ).toHaveLength(1);
    expect((await fetch(`${base}/api/telemetry?${query}&limit=0`)).status).toBe(
      400,
    );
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
    const bareAsset = await fetch(`${base}/api/asset?path=crop.png`);
    expect(bareAsset.status).toBe(200);
    expect(Buffer.from(await bareAsset.arrayBuffer())).toEqual(image);
    await mkdir(path.join(workspace.workspaceRoot, "other-assets"));
    await writeFile(
      path.join(workspace.workspaceRoot, "other-assets", "crop.png"),
      image,
    );
    const ambiguous = await fetch(`${base}/api/asset?path=crop.png`);
    expect(ambiguous.status).toBe(409);
    expect(await ambiguous.json()).toEqual({
      error:
        "Ambiguous asset file crop.png: assets/crop.png, other-assets/crop.png",
    });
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
    const missingAsset = await fetch(`${base}/api/asset?path=absent.png`);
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
      `${base}/api/asset?path=outside-assets%2Foutside.png`,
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
      const url = new URL(`/api/${route}`, base);
      expect((await fetch(url)).status).toBe(400);
      url.searchParams.set("session", "session-1");
      expect((await fetch(url)).status).toBe(200);
    }
    const sessionAsset = await fetch(
      `${base}/api/asset?path=session.png&session=session-1`,
    );
    expect(sessionAsset.status).toBe(200);
    expect(Buffer.from(await sessionAsset.arrayBuffer())).toEqual(image);
    for (const route of ["verify", "drain"]) {
      const response = await fetch(`${base}/api/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          workspaceRoot: workspace.workspaceRoot,
          sessionId: "session-1",
          ...(route === "drain" ? { timeoutMs: 500 } : {}),
        }),
      });
      expect(response.status).toBe(200);
      const missing = await fetch(`${base}/api/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceRoot: workspace.workspaceRoot }),
      });
      expect(missing.status).toBe(400);
    }
    const freshWorkspace = path.join(workspace.workspaceRoot, "uninitialized");
    await mkdir(freshWorkspace);
    const freshQuery = `workspace=${encodeURIComponent(freshWorkspace)}`;
    expect((await fetch(`${base}/api/memory?${freshQuery}`)).status).toBe(404);
    const freshStatus = await fetch(`${base}/api/status?${freshQuery}`);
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
    const freshTelemetry = await fetch(`${base}/api/telemetry?${freshQuery}`);
    expect(freshTelemetry.status).toBe(200);
    expect(await freshTelemetry.json()).toEqual([]);
    const freshVerification = await fetch(`${base}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceRoot: freshWorkspace }),
    });
    expect(freshVerification.status).toBe(200);
    expect(await freshVerification.json()).toMatchObject({
      valid: false,
      errors: [
        {
          code: "UNINITIALIZED_WORKSPACE",
          message: expect.stringContaining("memories.md"),
        },
      ],
    });
    await expect(
      lstat(path.join(freshWorkspace, ".arm")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });
    await daemon.start();
    const client = new ArmDaemonClient({ stateRoot });
    await expect(
      client.telemetry({ workspaceRoot: freshWorkspace }),
    ).resolves.toEqual([]);
    expect((await fetch(`${base}/api/status`)).status).toBe(400);
    const onlineStatus = await fetch(`${base}/api/status?${freshQuery}`);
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
