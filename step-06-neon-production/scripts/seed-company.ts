// Copies the demo company's sample sales into your own company, so your
// signed-in account sees data when it calls the sales tools.
//
//   npm run db:seed -- <your-org-id>      (seeds the database in .dev.vars.dev)
//
// Your org id is your company's id in the step 6 D1 sign-in database (see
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
const ORG_ID = /^[A-Za-z0-9_-]{1,64}$/;

// Parents before children, so every foreign key finds its row. $1 is the
// target company, $2 the demo company.
const COPIES: { table: string; sql: string }[] = [
  {
    table: "staging.flat_sales",
    sql: `INSERT INTO staging.flat_sales
          SELECT $1, order_id, line_no, order_date, customer_name, customer_email, customer_city,
                 product_name, product_category, unit_price, quantity
          FROM staging.flat_sales WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "sales.categories",
    sql: `INSERT INTO sales.categories (org_id, category_id, name)
          SELECT $1, category_id, name FROM sales.categories WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "sales.products",
    sql: `INSERT INTO sales.products (org_id, product_id, category_id, name, list_price)
          SELECT $1, product_id, category_id, name, list_price FROM sales.products WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "sales.customers",
    sql: `INSERT INTO sales.customers (org_id, customer_id, name, email, city)
          SELECT $1, customer_id, name, email, city FROM sales.customers WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "sales.orders",
    sql: `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date)
          SELECT $1, order_id, customer_id, order_date FROM sales.orders WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
  {
    table: "sales.order_items",
    sql: `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
          SELECT $1, order_id, line_no, product_id, quantity, unit_price FROM sales.order_items WHERE org_id = $2
          ON CONFLICT DO NOTHING`,
  },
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
      for (const { table, sql } of COPIES) {
        const result = await client.query(sql, [orgId, DEMO_ORG_ID]);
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
