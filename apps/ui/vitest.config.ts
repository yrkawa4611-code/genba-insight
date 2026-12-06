import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  plugins: [react()],
  // Use one React installation even if an older apps/node_modules exists locally.
  resolve: {
    alias: {
      react: fileURLToPath(new URL("../../node_modules/react", import.meta.url)),
      "react-dom": fileURLToPath(new URL("../../node_modules/react-dom", import.meta.url)),
      "react-router": fileURLToPath(new URL("../../node_modules/react-router", import.meta.url)),
      "react-router-dom": fileURLToPath(new URL("../../node_modules/react-router-dom", import.meta.url)),
    },
  },
  ssr: { noExternal: ["react-router", "react-router-dom"] },
  test: {
    // Each jsdom worker is memory-heavy; avoid exhausting development/CI machines.
    maxWorkers: 2,
    environment: "jsdom",
    include: ["tests/**/*.test.tsx"],
    setupFiles: ["tests/setup.ts"],
  },
});
