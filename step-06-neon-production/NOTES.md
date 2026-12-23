**Live MCP URL:** not deployed yet

# Step 06 notes: production data tools

## How two companies are kept apart

1. **The company comes from the verified token.** `forTenant` in `src/db/client.ts` reads it, opens a transaction and sets `app.tenant_id` for that transaction only.
2. **Row-level security (migration 0008)** makes Postgres hide every other company's rows on all 9 tables, and refuse writes for another company. If no company is set, nothing is visible.
3. **Every query still filters on `org_id` itself.** One mistake in either guard doesn't show a company somebody else's rows.
4. **The Worker connects as `stockroom_connector` (migration 0006),** which has no `BYPASSRLS`, can't change the schema and can't `TRUNCATE`.

`FORCE ROW LEVEL SECURITY` is on, but it can't hold Neon's own `neondb_owner`, because that role has `BYPASSRLS`. That is why the Worker must never connect as the owner. `scripts/forced-rls.test.ts` shows that `FORCE` does hold an ordinary owner.

## Which check catches which bug

| Check | How it works |
| --- | --- |
| Data matrix (`test/data-matrix.test.ts`) | Acts as one company, as the Worker's role, against every table and every tool |
| Database rules (`test/database-rules.test.ts`) | Reads the policies, keys and rights from Postgres itself, so new tables are covered |
| Query check (`test/queries/query-check.test.ts`) | Runs every tool as the owner, which skips row-level security, so only the queries' own filters are left |

I planted three bugs, one at a time, on throwaway test databases, and removed each one afterwards:

| Planted bug | Data matrix | Database rules | Query check |
| --- | --- | --- | --- |
| A policy on `sales.customers` with `WITH CHECK (true)` | **Caught** (3 tests failed) | **Caught** | Passed |
| `list_orders` run outside `forTenant` | **Caught**: the company couldn't see its own orders | Passed | Passed |
| `list_orders` with no `org_id` in its `WHERE` | Passed | Passed | **Caught** |

- **Bug 1:** the matrix added a customer for another company, and Postgres accepted it.
- **Bug 2:** nothing leaked. With no company set, row-level security hides everything, so the tool came back empty. The matrix notices because it also checks that a company still sees its own rows.
- **Bug 3:** the matrix can't see this one, because row-level security quietly hides the other company's rows. The answer is right, but one of the two guards is gone. Only a check that switches row-level security off can notice.
