import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.ts";
import { DEMO_ORG_ID, seedCompany } from "./seed-company.ts";
import { createDatabase, dropDatabase, testServerUrl } from "./test-database.ts";

// The seed script gets its own migrated database, so its copies never touch
// the database the Worker tests read.
const serverUrl = testServerUrl();
let db: { name: string; url: string };
const quiet = () => {};

beforeAll(async () => {
  db = await createDatabase(serverUrl, "step11_seed_test");
  await migrate(db.url, undefined, quiet);
});

afterAll(async () => {
  await dropDatabase(serverUrl, db.name);
});

async function countsFor(orgId: string): Promise<Record<string, number>> {
  const client = new pg.Client({ connectionString: db.url });
  client.on("error", () => {});
  try {
    await client.connect();
    const { rows } = await client.query(
      `SELECT (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat,
              (SELECT count(*)::int FROM sales.customers   WHERE org_id = $1) AS customers,
              (SELECT count(*)::int FROM sales.products    WHERE org_id = $1) AS products,
              (SELECT count(description)::int FROM sales.products WHERE org_id = $1) AS descriptions,
              (SELECT count(*)::int FROM sales.orders      WHERE org_id = $1) AS orders,
              (SELECT count(*)::int FROM sales.order_items WHERE org_id = $1) AS items`,
      [orgId],
    );
    return rows[0];
  } finally {
    await client.end();
  }
}

describe("seed script", () => {
  it("copies every demo row into the given company", async () => {
    await seedCompany(db.url, "org_test_seed", quiet);
    expect(await countsFor("org_test_seed")).toEqual(await countsFor(DEMO_ORG_ID));
  });

  it("adds nothing when run a second time", async () => {
    const added = await seedCompany(db.url, "org_test_seed", quiet);
    expect(Object.values(added).every((n) => n === 0)).toBe(true);
  });

  it("refuses an org id that isn't one, and the demo company itself", async () => {
    await expect(seedCompany(db.url, "x'; DROP TABLE sales.orders; --", quiet)).rejects.toThrow("doesn't look like an org id");
    await expect(seedCompany(db.url, DEMO_ORG_ID, quiet)).rejects.toThrow("demo company itself");
  });
});
