import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Worker tests run under Node (never Bun: Miniflare fails with ECONNRESET there).
// Test files use: import { env, exports } from "cloudflare:workers";
// To apply D1 migrations in tests, use readD1Migrations / applyD1Migrations
// from "@cloudflare/vitest-plugin" (read in this config, apply in a setup file).
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  test: {
    include: ["**/*.worker.test.ts", "test/worker/**/*.test.ts"],
  },
});
