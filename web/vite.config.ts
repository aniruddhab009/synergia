import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `synergia serve` listens on 127.0.0.1:8600 (plan §12); the dev server proxies the API to it. SYNERGIA_API
// points it at another port (a second checkout's server, say).
const API = process.env.SYNERGIA_API ?? "http://127.0.0.1:8600";

export default defineConfig({
  plugins: [react(), babel({ presets: [reactCompilerPreset()] }), tailwindcss()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": API, "/ws": { target: API, ws: true } },
  },
  // the palette's cmdk is only imported lazily: pre-bundle it at start, so its first use never makes the dev
  // server re-optimise and reload the page
  optimizeDeps: { include: ["cmdk"] },
  build: { target: "es2023", sourcemap: true },
  test: { include: ["src/**/*.test.ts"], environment: "node" },
});
