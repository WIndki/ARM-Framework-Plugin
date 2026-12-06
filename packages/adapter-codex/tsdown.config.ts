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
    // dist/hook.js 需要作为独立可执行脚本运行在无 node_modules 的宿主插件缓存目录内。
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
