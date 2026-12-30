import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Gives the test D1 the same tables as the real one (migrations/). It runs before
// each test file and skips migrations that are already applied.
const migrations = (env as unknown as { TEST_MIGRATIONS: D1Migration[] }).TEST_MIGRATIONS;
await applyD1Migrations(env.AUTH_DB, migrations);
