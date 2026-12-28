// Secrets the Worker needs that `wrangler types` can't see (it only reads the
// bindings in wrangler.jsonc and whatever your own .dev.vars happens to hold).
// Declaring them here keeps the typecheck the same on every machine and in CI.
// There is no database connection string: the Worker uses its Hyperdrive bindings.
declare namespace Cloudflare {
  interface Env {
    /** .dev.vars locally, `wrangler secret put` when deployed. */
    BETTER_AUTH_SECRET: string;
    /** "test" in vitest.config.ts, to use the stand-in embedder. Not set anywhere else. */
    EMBEDDINGS?: string;
  }
}
