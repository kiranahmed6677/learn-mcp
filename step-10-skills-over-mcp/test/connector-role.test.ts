import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { asOwner, asWorker } from "./helpers";

const ROLE = "stockroom_connector";

// The Worker's database role (migration 0006). These fail if somebody recreates
// it in the Neon console, gives it more rights, or connects the Worker as the owner.
describe("the connector role", () => {
  it("is the role the Worker connects as, and the Worker holds no connection string", async () => {
    const { rows } = await asWorker((c) => c.query<{ me: string }>("SELECT current_user AS me"));
    expect(rows[0]?.me).toBe(ROLE);
    expect(env).not.toHaveProperty("DATABASE_URL");
  });

  it("can't bypass row-level security and has no other special right", async () => {
    const { rows } = await asOwner((c) =>
      c.query("SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = $1", [ROLE]),
    );
    expect(rows).toEqual([
      { rolbypassrls: false, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false },
    ]);
  });

  it("belongs to no other role and owns nothing", async () => {
    const { rows } = await asOwner((c) =>
      c.query<{ memberships: number; owned: number }>(
        `SELECT (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships,
                (SELECT count(*)::int FROM pg_class k WHERE k.relowner = r.oid) AS owned
         FROM pg_roles r WHERE r.rolname = $1`,
        [ROLE],
      ),
    );
    expect(rows).toEqual([{ memberships: 0, owned: 0 }]);
  });

  it("can read and write the sales tables, with fewer rights on settings and policies, and only read the staging tables", async () => {
    const { rows } = await asOwner((c) =>
      c.query<{ schema: string; rights: string }>(
        `SELECT DISTINCT n.nspname AS schema,
                concat_ws(' ',
                  CASE WHEN has_table_privilege($1, k.oid, 'SELECT') THEN 'select' END,
                  CASE WHEN has_table_privilege($1, k.oid, 'INSERT') THEN 'insert' END,
                  CASE WHEN has_table_privilege($1, k.oid, 'UPDATE') THEN 'update' END,
                  CASE WHEN has_table_privilege($1, k.oid, 'DELETE') THEN 'delete' END,
                  CASE WHEN has_table_privilege($1, k.oid, 'TRUNCATE') THEN 'truncate' END) AS rights
         FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
         WHERE k.relkind = 'r' AND n.nspname IN ('sales', 'staging') ORDER BY 1, 2`,
        [ROLE],
      ),
    );
    expect(rows).toEqual([
      { schema: "sales", rights: "select insert delete" }, // policy_passages: replaced, never edited
      { schema: "sales", rights: "select insert update" }, // company_settings, company_playbooks, policy_documents
      { schema: "sales", rights: "select insert update delete" },
      { schema: "staging", rights: "select" },
    ]);
  });

  it.each([
    ["create a table", "CREATE TABLE sales.sneaky (id int)"],
    ["create a table in public", "CREATE TABLE public.sneaky (id int)"],
    ["change a table", "ALTER TABLE sales.orders ADD COLUMN sneaky text"],
    ["drop a table", "DROP TABLE sales.order_items"],
    ["empty a table", "TRUNCATE sales.order_items"],
    ["change the spreadsheet", "DELETE FROM staging.flat_sales"],
    ["read the migration history", "SELECT * FROM public.schema_migrations"],
  ])("can't %s", async (_what, sql) => {
    // 42501 is Postgres's "insufficient privilege", which includes "must be owner".
    await expect(asWorker((c) => c.query(sql))).rejects.toMatchObject({ code: "42501" });
  });
});
