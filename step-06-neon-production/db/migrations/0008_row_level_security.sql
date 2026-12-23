-- 0008: row-level security: the database itself keeps the companies apart.
--
-- Until now, one forgotten "WHERE org_id = $1" would have shown one company
-- another company's rows. From here on, Postgres adds that condition to every
-- query by itself, for every table with business rows.
--
-- How it knows the company: forTenant (src/db/client.ts) sets app.tenant_id
-- for one transaction, from the verified token. If nobody set it,
-- current_setting(..., true) gives NULL, or '' on a connection that was used
-- before. No row matches either one, so a forgotten setting shows nothing
-- instead of everything.
--
-- ENABLE  makes the policies apply to other roles than the table's owner.
-- FORCE   makes them apply to the owner too. It can't hold a superuser or a
--         role with BYPASSRLS, and Neon's neondb_owner has BYPASSRLS. So the
--         real protection is that the Worker never connects as the owner (0006).
-- USING   decides which rows a query can see, change or delete.
-- WITH CHECK decides which rows it may write: nobody can add a row for another
--         company, or move a row to one.
--
-- Two things policies don't cover:
-- - TRUNCATE ignores them, so nobody gets that right, not even the owner.
-- - A migration that changes rows must set app.tenant_id itself on a host
--   where the owner has no BYPASSRLS.
--
-- A new table with business rows needs the same lines in its own migration.
-- test/database-rules.test.ts fails until it has them.

DO $$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'sales.customers', 'sales.categories', 'sales.products', 'sales.orders', 'sales.order_items',
    'staging.flat_sales', 'staging.order_lines_1nf', 'staging.orders_2nf', 'staging.order_lines_2nf'
  ]::regclass[]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    -- No TO and no FOR: the policy covers every role and every command.
    EXECUTE format(
      'CREATE POLICY one_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      business_table);
    -- An unset company can read as '', so no row may ever belong to ''.
    EXECUTE format('ALTER TABLE %s ADD CHECK (org_id <> '''')', business_table);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_connector', business_table);
  END LOOP;
END
$$;
