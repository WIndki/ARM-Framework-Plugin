import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { resolveArmCliEntrypoint } from "@/runtime/hook-utils";
import { createTempWorkspace, type TempWorkspace } from "@/testing";

const workspaces: TempWorkspace[] = [];

afterEach(async () => {
  while (workspaces.length > 0) {
    await workspaces.pop()?.cleanup();
  }
});

async function createPnpmGlobalLayout(root: string, hash = "hash-v11") {
  const pluginRoot = path.join(
    root,
    "store",
    "v11",
    "links",
    "@windki",
    "arm-codex",
    "0.1.0",
    "abc123",
    "node_modules",
    "@windki",
    "arm-codex",
    "dist",
  );
  const binDir = path.join(root, "bin");
  const cliBin = path.join(
    root,
    "global",
    "v11",
    hash,
    "node_modules",
    "@windki",
    "arm-cli",
    "dist",
    "bin.js",
  );
  await mkdir(pluginRoot, { recursive: true });
  await mkdir(binDir, { recursive: true });
  await mkdir(path.dirname(cliBin), { recursive: true });
  await writeFile(cliBin, "export {};\n");
  return { pluginRoot, binDir, cliBin };
}

function isolatedEnv(
  root: string,
  extra: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  return {
    HOME: path.join(root, "empty-home"),
    USERPROFILE: path.join(root, "empty-home"),
    APPDATA: path.join(root, "empty-appdata"),
    LOCALAPPDATA: path.join(root, "empty-localappdata"),
    PATH: "",
    ...extra,
  };
}

it("resolves arm CLI entrypoint from Windows arm.cmd shim on PATH", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const { pluginRoot, binDir, cliBin } = await createPnpmGlobalLayout(
    workspace.workspaceRoot,
  );
  await writeFile(
    path.join(binDir, "arm.cmd"),
    '@SETLOCAL\r\nnode "%~dp0\\..\\global\\v11\\hash-v11\\node_modules\\@windki\\arm-cli\\dist\\bin.js" %*\r\n',
  );

  const resolved = resolveArmCliEntrypoint(
    pluginRoot,
    undefined,
    isolatedEnv(workspace.workspaceRoot, { PATH: binDir }),
  );
  expect(resolved).toBe(cliBin);
});

it("resolves arm CLI entrypoint from arm.ps1 and POSIX arm shell shims on PATH", async () => {
  const workspace = await createTempWorkspace();
  workspaces.push(workspace);
  const { pluginRoot, binDir, cliBin } = await createPnpmGlobalLayout(
    workspace.workspaceRoot,
  );
  await writeFile(
    path.join(binDir, "arm.ps1"),
    '$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent\n& "node" "$basedir/../global/v11/hash-v11/node_modules/@windki/arm-cli/dist/bin.js" $args\n',
  );

  expect(
    resolveArmCliEntrypoint(
      pluginRoot,
      undefined,
      isolatedEnv(workspace.workspaceRoot, { PATH: binDir }),
    ),
  ).toBe(cliBin);

  const posixWorkspace = await createTempWorkspace();
  workspaces.push(posixWorkspace);
  const posixLayout = await createPnpmGlobalLayout(
    posixWorkspace.workspaceRoot,
  );
  await writeFile(
    path.join(posixLayout.binDir, "arm"),
    '#!/bin/sh\nbasedir=$(dirname "$0")\nexec node "$basedir/../global/v11/hash-v11/node_modules/@windki/arm-cli/dist/bin.js" "$@"\n',
  );

  expect(
    resolveArmCliEntrypoint(
      posixLayout.pluginRoot,
      undefined,
      isolatedEnv(posixWorkspace.workspaceRoot, { PATH: posixLayout.binDir }),
    ),
  ).toBe(posixLayout.cliBin);
});

it("resolves arm CLI entrypoint from PNPM_HOME and LOCALAPPDATA pnpm global v11 directories when PATH is empty", async () => {
  const pnpmHomeWorkspace = await createTempWorkspace();
  workspaces.push(pnpmHomeWorkspace);
  const first = await createPnpmGlobalLayout(pnpmHomeWorkspace.workspaceRoot);

  expect(
    resolveArmCliEntrypoint(
      first.pluginRoot,
      undefined,
      isolatedEnv(pnpmHomeWorkspace.workspaceRoot, {
        PNPM_HOME: pnpmHomeWorkspace.workspaceRoot,
      }),
    ),
  ).toBe(first.cliBin);

  const localWorkspace = await createTempWorkspace();
  workspaces.push(localWorkspace);
  const localAppData = path.join(localWorkspace.workspaceRoot, "Local");
  const pnpmRoot = path.join(localAppData, "pnpm");
  const second = await createPnpmGlobalLayout(pnpmRoot);

  expect(
    resolveArmCliEntrypoint(
      second.pluginRoot,
      undefined,
      isolatedEnv(localWorkspace.workspaceRoot, {
        LOCALAPPDATA: localAppData,
      }),
    ),
  ).toBe(second.cliBin);
});
