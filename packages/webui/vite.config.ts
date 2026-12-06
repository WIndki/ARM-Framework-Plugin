import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const dirname = import.meta.dirname;

export default defineConfig({
  root: path.resolve(dirname, "app"),
  base: "/",
  plugins: [react(), tailwindcss()],
  server: {
    proxy: { "/api": { target: "http://127.0.0.1:4318", changeOrigin: true } },
  },
  resolve: { alias: { "@": path.resolve(dirname, "src") } },
  build: {
    outDir: path.resolve(dirname, "dist/client"),
    emptyOutDir: true,
    sourcemap: false,
  },
});
