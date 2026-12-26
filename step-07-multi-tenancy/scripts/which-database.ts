// Shows which live database holds each company's rows. It only reads.
//
//   npm run db:where -- live      (or dev)
//
// The two databases can't see each other. So if a company has rows in only one
// of them, every order its tools show can only have come from that one.

import pg from "pg";
import { readTenantUrls, type Stage } from "./tenant-databases.ts";

const COMPANIES = `
  SELECT o.org_id AS company, count(*)::int AS orders, max(o.order_id) AS "newest order", s.currency
  FROM sales.orders o LEFT JOIN sales.company_settings s ON s.org_id = o.org_id
  GROUP BY o.org_id, s.currency ORDER BY o.org_id`;

const stage = process.argv[2];
if (stage !== "dev" && stage !== "live") {
  console.error("Usage: npm run db:where -- dev|live");
  process.exit(1);
}
for (const { binding, url } of readTenantUrls(stage satisfies Stage, "DATABASE_URL")) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY"); // Postgres refuses any write
    console.log(`\n${binding} (${new URL(url).hostname.split(".")[0]})`);
    console.table((await client.query(COMPANIES)).rows);
  } finally {
    await client.end();
  }
}
