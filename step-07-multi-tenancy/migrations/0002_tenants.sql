-- Which isolation tier each company is on (TENANCY.md, section 3).
--
-- Here in D1, beside the companies and members, because the server reads D1 on
-- every request and must know the tier before it can choose a Neon database.
--
-- A company with no row is on the shared tier, so a new sign-up works at once.
-- "binding" is only the name of a Hyperdrive binding, never a connection string.
CREATE TABLE "tenants" (
  "org_id"  text NOT NULL PRIMARY KEY REFERENCES "organization" ("id") ON DELETE CASCADE,
  "tier"    text NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'enterprise')),
  "binding" text,
  -- An enterprise company must say where its data is; a shared one must not.
  -- IS NOT NULL is needed: a CHECK that comes out as NULL counts as passed.
  CHECK (("tier" = 'shared' AND "binding" IS NULL)
      OR ("tier" = 'enterprise' AND "binding" IS NOT NULL AND "binding" <> ''))
);
