import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Run the tests inside the Workers runtime (workerd), using the same Worker
// and settings as `wrangler dev` and `wrangler deploy`.
export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
    }),
  ],
  test: {
    // The first request in each test file loads Better Auth and its plugins into
    // the Workers runtime, which takes about 15 seconds the first time. 30 seconds
    // leaves room for that without hiding a test that really hangs.
    testTimeout: 30_000,
  },
});
