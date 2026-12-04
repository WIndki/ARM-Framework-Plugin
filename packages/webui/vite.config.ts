import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const dirname = import.meta.dirname;

export default defineConfig({
  root: path.resolve(dirname, "app"),
  base: "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@app": path.resolve(dirname, "app"),
      "@/app": path.resolve(dirname, "app"),
    },
  },
  build: {
    outDir: path.resolve(dirname, "dist/client"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
