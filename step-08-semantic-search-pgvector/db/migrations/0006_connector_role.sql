-- 0006: the least-privilege role the Worker connects as.
--
-- Two roles from now on:
-- - the owner (neondb_owner) runs migrations and seeds, and nothing else;
-- - stockroom_connector is the Worker's role. It works with rows and can't
--   change the schema.
--
-- Why here and not in the Neon console: a role made in the console or API joins
-- neon_superuser and gets BYPASSRLS, which skips every row-level security
-- policy. A role made in SQL gets only what is written below.
--
-- No password here, because this file is in git. The role can't log in until
-- you run `npm run db:connector-password -- <file>` for the branch.
--
-- A role belongs to the whole Neon branch, not to one database. Each test run
-- migrates a new database on the same branch, so the role may already exist.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    BEGIN
      CREATE ROLE stockroom_connector
        NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION;
    EXCEPTION WHEN duplicate_object OR unique_violation THEN
      NULL; -- Another test run created it a moment ago.
    END;
  END IF;

  -- Never carry on with a role that has more rights than it should, for
  -- example one somebody made in the Neon console under the same name.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stockroom_connector'
      AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
  ) OR EXISTS (
    SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member
    WHERE r.rolname = 'stockroom_connector'
  ) THEN
    RAISE EXCEPTION 'stockroom_connector already exists with more rights than it should have. Drop that role, then run the migrations again.';
  END IF;
END
$$;

GRANT USAGE ON SCHEMA sales, staging TO stockroom_connector;

-- Business rows: read and write, but no TRUNCATE, which skips row-level security.
GRANT SELECT, INSERT, UPDATE, DELETE
  ON sales.customers, sales.categories, sales.products, sales.orders, sales.order_items
  TO stockroom_connector;

-- The old spreadsheet and its 1NF and 2NF steps: only compared, never changed.
GRANT SELECT
  ON staging.flat_sales, staging.order_lines_1nf, staging.orders_2nf, staging.order_lines_2nf
  TO stockroom_connector;
