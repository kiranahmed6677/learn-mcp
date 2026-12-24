import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { buildAuthOptions } from "./src/auth/options";

// Used only by `npx auth generate`, which runs in Node and can't load the Worker's
// cloudflare:workers env. It has the same plugins as the Worker, so the SQL matches.
// The in-memory database starts empty, so the CLI writes the whole schema.
// The values below are placeholders: this instance never serves a request.
export const auth = betterAuth(
  buildAuthOptions({
    baseURL: "http://localhost:8787",
    secret: "cli-only-placeholder-not-a-real-secret",
    database: new DatabaseSync(":memory:"),
  }),
);
