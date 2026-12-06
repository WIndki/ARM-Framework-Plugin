import { defineConfig } from "tsdown";

export default defineConfig([
  {
    entry: ["./src/index.ts"],
    format: ["esm"],
    target: "node22",
    clean: true,
    dts: { resolver: "tsc" },
    sourcemap: true,
    fixedExtension: false,
    unbundle: true,
    deps: { neverBundle: [/^@windki\/arm-/] },
  },
  {
    entry: ["./src/hook.ts"],
    format: ["esm"],
    target: "node22",
    clean: false,
    dts: false,
    sourcemap: false,
    fixedExtension: false,
    unbundle: false,
    minify: true,
    deps: { alwaysBundle: [/^@windki\/arm-/, /^zod$/] },
  },
]);
