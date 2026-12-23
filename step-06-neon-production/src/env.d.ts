// Secrets the Worker needs that `wrangler types` can't see (it only reads the
// bindings in wrangler.jsonc and whatever your own .dev.vars happens to hold).
// Declaring them here keeps the typecheck the same on every machine and in CI.
declare namespace Cloudflare {
  interface Env {
    /** Neon connection string: .dev.vars locally, `wrangler secret put` when deployed. */
    DATABASE_URL: string;
  }
}
