import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate } from "./migrate.ts";
import { DEMO_ORG_ID, seedCompany } from "./seed-company.ts";
import { createDatabase, dropDatabase, testServerUrl } from "./test-database.ts";

// Neon's owner role has BYPASSRLS, so FORCE ROW LEVEL SECURITY does nothing for
// it. Other hosts give the owner no such right. This hands the tables to an
// ordinary owner, to prove that FORCE holds it and the seed script still works.

const serverUrl = testServerUrl();
const role = `step07_owner_${randomBytes(4).toString("hex")}`;
const password = `${randomBytes(24).toString("base64url")}aA1-`;
let db: { name: string; url: string };
let ownerUrl: string;

async function query<T extends object>(url: string, sql: string): Promise<T[]> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  try {
    await client.connect();
    const result = await client.query<T>(sql);
    return result.rows;
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  db = await createDatabase(serverUrl, "step07_forced_rls_test");
  await migrate(db.url, undefined, () => {});
  await query(
    db.url,
    `CREATE ROLE ${role} LOGIN NOBYPASSRLS PASSWORD '${password}';
     GRANT ${role} TO CURRENT_USER WITH SET TRUE;
     GRANT USAGE, CREATE ON SCHEMA sales, staging TO ${role};
     DO $$ DECLARE t regclass; BEGIN
       FOR t IN SELECT k.oid::regclass FROM pg_class k WHERE k.relkind = 'r' AND k.relnamespace IN ('sales'::regnamespace, 'staging'::regnamespace)
       LOOP EXECUTE format('ALTER TABLE %s OWNER TO ${role}', t); END LOOP;
     END $$;`,
  );
  const url = new URL(db.url);
  url.username = role;
  url.password = password;
  ownerUrl = url.toString();
}, 60_000);

afterAll(async () => {
  // The database first: a role that still owns tables can't be dropped.
  await dropDatabase(serverUrl, db.name);
  await query(serverUrl, `DROP ROLE IF EXISTS ${role}`);
});

describe("an ordinary table owner", () => {
  it("sees no rows without a company, because row-level security is forced", async () => {
    expect(await query(ownerUrl, "SELECT count(*)::int AS n FROM sales.orders")).toEqual([{ n: 0 }]);
  });

  it("can still seed a company, because the script sets the company", async () => {
    await seedCompany(ownerUrl, "org_forced_seed", () => {});
    const counts = await query(
      db.url,
      `SELECT count(*) FILTER (WHERE org_id = 'org_forced_seed')::int AS copied,
              count(*) FILTER (WHERE org_id = '${DEMO_ORG_ID}')::int AS demo FROM sales.order_items`,
    );
    expect(counts).toEqual([{ copied: 610, demo: 610 }]);
  });
});
