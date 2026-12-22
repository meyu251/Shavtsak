import { defineConfig } from "vitest/config";
import path from "node:path";

// Dates are computed in the user's local time zone; pin Israel so results are the same on every machine.
process.env.TZ = "Asia/Jerusalem";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname) } },
  test: { include: ["tests/unit/**/*.test.ts"] },
});
