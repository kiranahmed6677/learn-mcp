// Copies the demo company's sample sales into your own company, so your
// signed-in account sees data when it calls the sales tools.
//
//   npm run db:seed -- <your-org-id>      (seeds the database in .dev.vars.dev)
//
// Your org id is your company's id in the step 10 D1 sign-in database (see
// NOTES.md, "Seed your own company"). It is an input here, never guessed.
//
// Safe to run twice: rows that already exist are skipped (ON CONFLICT DO
// NOTHING). Everything runs in one transaction, so a failure copies nothing.
// The ids are copied as they are: that is fine, because every key starts with
// org_id, so customer 3 of your company and customer 3 of the demo company are
// different rows.

import pg from "pg";
import { describeTarget } from "./migrate.ts";

export const DEMO_ORG_ID = "org_demo_stockroom";

// Better Auth ids are letters and digits; allow - and _ too, and nothing else.
export const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Parents before children, so every foreign key finds its row.
const TABLES = [
  "staging.flat_sales",
  "sales.categories",
  "sales.products",
  "sales.customers",
  "sales.orders",
  "sales.order_items",
];

/** Copies the demo data into orgId. Returns how many rows each table gained. */
export async function seedCompany(
  connectionString: string,
  orgId: string,
  log: (line: string) => void = console.log,
): Promise<Record<string, number>> {
  if (!ORG_ID.test(orgId)) throw new Error(`"${orgId}" doesn't look like an org id (letters, digits, - and _ only).`);
  if (orgId === DEMO_ORG_ID) throw new Error("That is the demo company itself. Pass your own company's org id.");

  const client = new pg.Client({ connectionString });
  client.on("error", (error) => console.error("postgres client error", error));
  const added: Record<string, number> = {};
  try {
    await client.connect();
    await client.query("BEGIN");
    try {
      // Row-level security shows one company at a time, so first read as the
      // demo company, then write as the target. (Neon's owner role skips
      // row-level security; this script also works for an owner that doesn't.)
      await setCompany(client, DEMO_ORG_ID);
      const copies = new Map<string, string>();
      for (const table of TABLES) {
        // As text, so numbers pass through untouched by JavaScript.
        const { rows } = await client.query<{ data: string }>(
          `SELECT coalesce(jsonb_agg(to_jsonb(t)), '[]')::text AS data FROM ${table} t WHERE org_id = $1`,
          [DEMO_ORG_ID],
        );
        copies.set(table, rows[0]!.data);
      }

      await setCompany(client, orgId);
      for (const table of TABLES) {
        // The same rows with only the company changed.
        const result = await client.query(
          `INSERT INTO ${table}
           SELECT (jsonb_populate_record(NULL::${table}, demo || jsonb_build_object('org_id', $1::text))).*
           FROM jsonb_array_elements($2::jsonb) demo
           ON CONFLICT DO NOTHING`,
          [orgId, copies.get(table)],
        );
        added[table] = result.rowCount ?? 0;
        log(`${table}: ${added[table]} row(s) added`);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    await client.end();
  }
  return added;
}

/** Sets the company for the rest of this transaction, as forTenant does in the Worker. */
export async function setCompany(client: pg.Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

// Run from the command line: node --env-file=.dev.vars.dev scripts/seed-company.ts <org-id>
if (import.meta.main) {
  const connectionString = process.env.DATABASE_URL;
  const orgId = process.argv[2];
  if (!connectionString || !orgId) {
    console.error("Usage: npm run db:seed -- <your-org-id>   (DATABASE_URL comes from .dev.vars.dev)");
    process.exit(1);
  }
  console.log(`seeding company ${orgId} on ${describeTarget(connectionString)}`);
  try {
    await seedCompany(connectionString, orgId);
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
