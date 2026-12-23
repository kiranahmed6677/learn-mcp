import { describe, expect, it } from "vitest";
import { asOwner } from "./helpers";

// Rules every table must follow, read from Postgres's own catalog. A table
// added in a later migration is checked too, without anyone adding it here.

const OURS = "n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'";
const ONE_COMPANY = "(org_id = current_setting('app.tenant_id'::text, true))";
/** The one table without business rows: the migration runner's own list. */
const NOT_BUSINESS = "public.schema_migrations";

const rows = async <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> =>
  asOwner(async (c) => (await c.query<T>(sql, params)).rows);

describe("database rules", () => {
  it("every business table forces row-level security, with exactly the one-company policy", async () => {
    const tables = await rows<{ table: string }>(
      `SELECT n.nspname || '.' || k.relname AS "table", k.relrowsecurity AS enabled, k.relforcerowsecurity AS forced,
              (SELECT coalesce(jsonb_agg(jsonb_build_object('permissive', p.polpermissive, 'command', p.polcmd, 'everyRole', p.polroles = '{0}',
                        'using', pg_get_expr(p.polqual, p.polrelid), 'check', pg_get_expr(p.polwithcheck, p.polrelid))), '[]')
               FROM pg_policy p WHERE p.polrelid = k.oid) AS policies
       FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
       WHERE k.relkind IN ('r', 'p') AND ${OURS} ORDER BY 1`,
    );
    const business = tables.filter((t) => t.table !== NOT_BUSINESS);
    expect(business.length).toBeGreaterThanOrEqual(9);
    for (const { table, ...rest } of business) {
      expect(rest, table).toEqual({
        enabled: true,
        forced: true,
        // "*" is every command. A second policy would widen access, because policies add up.
        policies: [{ permissive: true, command: "*", everyRole: true, using: ONE_COMPANY, check: ONE_COMPANY }],
      });
    }
  });

  it("every key of every business table includes the company", async () => {
    // Postgres checks keys without row-level security, so the company must be in them.
    const keys = await rows<{ key: string; has_company: boolean }>(
      `SELECT k.oid::regclass || ' ' || con.conname AS key,
              EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = k.oid AND a.attname = 'org_id' AND a.attnum = ANY(con.conkey)) AS has_company
       FROM pg_constraint con JOIN pg_class k ON k.oid = con.conrelid JOIN pg_namespace n ON n.oid = k.relnamespace
       WHERE con.contype IN ('p', 'u', 'f') AND ${OURS} AND n.nspname || '.' || k.relname <> $1`,
      [NOT_BUSINESS],
    );
    expect(keys.length).toBeGreaterThan(9);
    expect(keys.filter((k) => !k.has_company)).toEqual([]);
  });

  it("nobody may TRUNCATE a business table, because TRUNCATE ignores row-level security", async () => {
    const allowed = await rows(
      `SELECT k.oid::regclass::text AS "table", r.rolname AS role
       FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
       JOIN pg_roles r ON r.oid = k.relowner OR r.rolname = 'stockroom_connector'
       WHERE k.relkind IN ('r', 'p') AND ${OURS} AND n.nspname || '.' || k.relname <> $1
         AND has_table_privilege(r.oid, k.oid, 'TRUNCATE')`,
      [NOT_BUSINESS],
    );
    expect(allowed).toEqual([]);
  });

  it("the connector can't reach a SECURITY DEFINER function, which runs with its owner's rights", async () => {
    const reachable = await rows(
      `SELECT p.oid::regprocedure::text AS function FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.prosecdef AND ${OURS} AND has_function_privilege('stockroom_connector', p.oid, 'EXECUTE')`,
    );
    expect(reachable).toEqual([]);
  });

  it("the connector can't read a view that skips the policies, or a materialized view", async () => {
    const unsafe = await rows(
      `SELECT k.oid::regclass::text AS view FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
       WHERE ${OURS} AND has_table_privilege('stockroom_connector', k.oid, 'SELECT')
         AND (k.relkind = 'm' OR (k.relkind = 'v' AND NOT coalesce(k.reloptions::text[] && ARRAY['security_invoker=true', 'security_invoker=on'], false)))`,
    );
    expect(unsafe).toEqual([]);
  });
});
