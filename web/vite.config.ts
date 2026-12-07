import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `synergia serve` listens on 127.0.0.1:8600 (plan §12); the dev server proxies the API to it.
const API = "http://127.0.0.1:8600";

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": API, "/ws": { target: API, ws: true } },
  },
  build: { target: "es2023", sourcemap: true },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
