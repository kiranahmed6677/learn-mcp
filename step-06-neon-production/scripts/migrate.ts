// The migration runner: applies db/migrations/NNNN_name.sql to a Postgres
// database, in number order, once each.
//
//   npm run db:migrate         migrates the database in .dev.vars.dev (your step-06-dev branch)
//
// Why our own runner and not a tool: it is one short file you can read, it runs
// plain SQL (so you see every statement), and the same files build every Neon
// branch (step-06-dev, step-06, step-06-test) identically.
//
// The rules it enforces:
// - Each file runs in its own transaction: it applies completely or not at all.
//   So a migration file must not contain its own BEGIN or COMMIT.
// - Each applied file is recorded in public.schema_migrations with a checksum.
//   A file never runs twice, and changing a file that already ran is refused:
//   to change the schema, add a new numbered file instead.
// - A Postgres advisory lock means two runs at once can't both apply a file.
//
// Node runs this TypeScript file directly (type stripping), so it uses only
// syntax Node can strip: no enums, no namespaces.

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

export const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "db", "migrations");

// 0001_schemas.sql, 0002_flat_sales.sql, ...: four digits keep the order obvious.
const FILE_NAME = /^\d{4}_[a-z0-9_]+\.sql$/;

// Any fixed number works, as long as every run of this runner uses the same one.
const LOCK_ID = 505_2026;

/** Applies every migration that hasn't run yet. Returns the files it applied. */
export async function migrate(
  connectionString: string,
  dir: string = MIGRATIONS_DIR,
  log: (line: string) => void = console.log,
): Promise<string[]> {
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  const badName = files.find((f) => !FILE_NAME.test(f));
  if (badName) throw new Error(`${badName}: name migration files like 0002_flat_sales.sql (four digits, an underscore, lowercase words).`);

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("postgres client error", error));
  try {
    await client.connect();
    // Session-level lock: released when the connection ends, even after an error.
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name       text        PRIMARY KEY,
        checksum   text        NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const { rows } = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM public.schema_migrations",
    );
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));

    const ran: string[] = [];
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const previous = applied.get(file);
      if (previous !== undefined) {
        if (previous !== checksum) {
          throw new Error(
            `${file} was changed after it was applied. Never edit an applied migration: undo your edit and add a new numbered file instead.`,
          );
        }
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [file, checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file} failed and was rolled back, so nothing in it was applied: ${(error as Error).message}`);
      }
      log(`applied ${file}`);
      ran.push(file);
    }
    if (ran.length === 0) log("nothing to apply: the database is up to date");
    return ran;
  } finally {
    await client.end();
  }
}

/** Where a connection string points, without the password, so you can check the branch. */
export function describeTarget(connectionString: string): string {
  const url = new URL(connectionString);
  return `${url.hostname}${url.pathname}`;
}

// Run from the command line: node --env-file=.dev.vars.dev scripts/migrate.ts
if (import.meta.main) {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is not set. Add your Neon step-06-dev branch's connection string to .dev.vars.dev (see .dev.vars.dev.example).");
    process.exit(1);
  }
  console.log(`migrating ${describeTarget(connectionString)}`);
  try {
    await migrate(connectionString);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
