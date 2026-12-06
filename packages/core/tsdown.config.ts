import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "./src/index.ts",
    "./src/testing.ts",
    "./src/daemon-client.ts",
    "./src/contracts.ts",
  ],
  format: ["esm"],
  target: "node22",
  clean: true,
  dts: { resolver: "tsc" },
  sourcemap: true,
  fixedExtension: false,
  unbundle: true,
  deps: { neverBundle: [/^@windki\/arm-/] },
});
