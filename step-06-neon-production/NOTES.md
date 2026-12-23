**Live MCP URL:** https://learn-mcp-step-06.kiranahmed-dev.workers.dev/mcp

# Step 06 notes: production data tools

The step 05 sales server, made ready for real customers. It reaches Neon through Cloudflare Hyperdrive as a weak database role, pages through orders, creates orders safely, and the database itself keeps companies apart.

Step 06 has its own Worker (`learn-mcp-step-06`), D1 sign-in database (`learn-mcp-step-06-auth`), Hyperdrive config and Neon branches, so step 05 stays live while it is graded.

## How to run, test and deploy

All commands run inside `step-06-neon-production/`. This step uses Wrangler and `wrangler.jsonc`.

| Neon branch | Used for | Git-ignored file with its connection strings |
| --- | --- | --- |
| `step-06` | The deployed server (production) | `.dev.vars.step06` |
| `step-06-dev` | Local work | `.dev.vars.dev` |
| `step-06-test` | Test runs, each in its own throwaway database | `.dev.vars.test` |

Each of these files holds the owner's string and, after the password command below, the connector's. `.dev.vars` holds only the sign-in settings, because the local Worker is given everything in it.

| What | Command |
| --- | --- |
| Install | `npm install` |
| Type-check | `npm run typecheck` |
| Test | `npm test` |
| Run locally (`step-06-dev`) | `npm run dev` |
| Apply migrations to `step-06-dev` | `npm run db:migrate` |
| Give the connector role a new password on a branch | `npm run db:connector-password -- .dev.vars.dev` |
| Copy the demo data into a company (dev) | `npm run db:seed -- <org-id>` |

Deploying, in this order:

1. **Migrate production:** `node --env-file=.dev.vars.step06 scripts/migrate.ts`
2. **Set the connector's password:** `npm run db:connector-password -- .dev.vars.step06`. It is random, never printed, and saved only in that file.
3. **Create Hyperdrive with caching off,** in PowerShell. The string is read from the file, so the password stays out of the screen and the command history. Then put the ID in `wrangler.jsonc`.

   ```powershell
   $c = (Get-Content .dev.vars.step06 | Where-Object { $_ -like 'CONNECTOR_DATABASE_URL=*' }) -replace '^CONNECTOR_DATABASE_URL=', ''
   npx wrangler hyperdrive create learn-mcp-step-06 --caching-disabled --sslmode require --update-config=false --connection-string "$c"
   Remove-Variable c
   ```

4. **Create the live sign-in tables:** `npx wrangler d1 migrations apply learn-mcp-step-06-auth --remote`
5. **Deploy:** `npx wrangler deploy`
6. **Set the only secret:** `npx wrangler secret put BETTER_AUTH_SECRET` (a random value). There is no `DATABASE_URL` secret.
7. **Sign up** through Claude, then find the company's ID: `npx wrangler d1 execute learn-mcp-step-06-auth --remote --command "SELECT id, name FROM organization"`
8. **Seed that company:** `node --env-file=.dev.vars.step06 scripts/seed-company.ts <org-id>`

Running step 2 again changes the password in Neon only. Hyperdrive keeps its own copy, so it must be updated too, or the live server can't log in.

## What was built and why

- **Hyperdrive.** Opening a Postgres connection takes several network trips, and Neon allows a limited number. Hyperdrive keeps some open and lends one to each transaction.
- **Query caching off.** The cache matches on the query and its values. It doesn't see which company the transaction is for, so it could give one company another's saved answer.
- **Two database roles (migration 0006).** The owner runs migrations and seeds. The Worker connects as `stockroom_connector`, which works with rows but can't change the schema, `TRUNCATE` or bypass row-level security. It is made in SQL because a role made in the Neon console gets `BYPASSRLS`.
- **`list_orders`.** Filters by date, customer and product, 20 orders per page and 50 at most. It uses a cursor ("continue after this order") because page numbers shift when somebody adds an order. Migration 0007 adds the index that keeps pages fast.
- **`get_sales_summary`.** Totals plus a breakdown by month, product or customer. It reuses the queries of `answer_business_question`, so the numbers always agree.
- **`create_order`.** Saves the order and its lines in one transaction, all or nothing.
  - The database copies today's catalog price into `unit_price`. The tool has no price or company input.
  - A short lock per company gives two orders made at the same moment different numbers.
  - Calling it twice makes two orders, so its description tells the model to ask the user first.
- **`compare_designs` changed.** It now compares only orders that were in the old spreadsheet, because new orders never were.

### How two companies are kept apart

1. **The company comes from the verified token.** `forTenant` in `src/db/client.ts` reads it, opens a transaction and sets `app.tenant_id` for that transaction only.
2. **Row-level security (migration 0008)** makes Postgres hide every other company's rows on all 9 tables, and refuse writes for another company. If no company is set, nothing is visible.
3. **Every query still filters on `org_id` itself.** One mistake in either guard doesn't show a company somebody else's rows.
4. **"Not found" is the same** whether a customer or product doesn't exist or belongs to another company.
5. **Logs hold only the tool's name and an error code,** never rows, SQL or connection strings.

## Test results

**Automated: 186 tests in 20 files, all passing,** and a clean type-check. The Worker under test connects as `stockroom_connector`, to a real Postgres database.

- **Paging:** all 305 demo orders appear exactly once and add up to $15,833.40, also when an order is added between two pages.
- **Creating orders:** a failed line leaves no order behind, a later price change doesn't touch the order, and 10 orders made at once get 10 different numbers.
- **Isolation:** see the next section.

**Live, in both apps:**

| Screenshot | Shows |
| --- | --- |
| `claude.png` | Claude listing my latest orders through `list_orders`: 40 of 305, two pages of 20 |
| `claude-create-order.png` | Claude showing the order and asking first, then creating SO-1306 for Bilal Traders: 3 Basmati Rice 5kg and 2 Cooking Oil 3L, total 57.00 |
| `chatgpt.png` | ChatGPT listing the latest orders and the next page, with Claude's SO-1306 at the top |
| `chatgpt-create-order.png` | ChatGPT creating SO-1307 for Al-Noor Mart after I confirmed: 2 Instant Noodles 30-pack |

Both orders are in the `step-06` branch, at the catalog prices of that day (57.00 and 16.20).

**Queries really go through Hyperdrive:**

- On the `step-06` branch, this query showed 4 connections, all from `stockroom_connector` with the name `Cloudflare Hyperdrive`:

  ```sql
  SELECT usename, application_name, state, state_change FROM pg_stat_activity
  WHERE usename = 'stockroom_connector' ORDER BY state_change DESC;
  ```

- The Worker has no other way in: its only secret is `BETTER_AUTH_SECRET`, and its only database bindings are D1 and Hyperdrive.
- `npx wrangler hyperdrive get <id>` shows caching disabled and the user `stockroom_connector`.

## The three planted bugs

| Check | How it works |
| --- | --- |
| Data matrix (`test/data-matrix.test.ts`) | Acts as one company, as the Worker's role, against every table and every tool |
| Database rules (`test/database-rules.test.ts`) | Reads the policies, keys and rights from Postgres itself, so new tables are covered |
| Query check (`test/queries/query-check.test.ts`) | Runs every tool as the owner, which skips row-level security, so only the queries' own filters are left |

I planted three bugs, one at a time, on throwaway test databases, and removed each one afterwards:

| Planted bug | Data matrix | Database rules | Query check |
| --- | --- | --- | --- |
| A policy on `sales.customers` with `WITH CHECK (true)` | **Caught** (3 tests failed) | **Caught** | Missed |
| `list_orders` run outside `forTenant` | **Caught**: the company couldn't see its own orders | Missed | Missed |
| `list_orders` with no `org_id` in its `WHERE` | Missed | Missed | **Caught** |

- **Bug 1:** the matrix added a customer for another company, and Postgres accepted it.
- **Bug 2:** nothing leaked. With no company set, row-level security hides everything, so the tool came back empty. The matrix notices because it also checks that a company still sees its own rows.
- **Bug 3:** the matrix can't see this one, because row-level security quietly hides the other company's rows. The answer is right, but one of the two guards is gone. Only a check that skips row-level security can notice.

## Problems we hit and how we fixed them

- **The compatibility date was too new.**
  - **What happened:** the step was created on 2026-12-23, but the local server refused to start with that date.
  - **Cause:** the Workers runtime inside the pinned Wrangler supports dates only up to 2026-12-21.
  - **Fix:** `compatibility_date` is 2026-12-21, so no package had to change during the copy.
- **2026-02-30 was accepted as a real date.**
  - **Cause:** JavaScript reads it as 2 March instead of refusing it. Postgres then failed, and the user saw a misleading "couldn't be reached" message. Step 05 has the same small bug.
  - **Fix:** `src/tools/inputs.ts` checks that the date comes back unchanged, and every tool with a date uses it.
- **Neon's owner role has `BYPASSRLS`.**
  - **What it means:** `neondb_owner` skips every policy, and `FORCE ROW LEVEL SECURITY` can't stop it.
  - **What we did:** the real protection is that the Worker never connects as the owner, and a test fails if its role ever gets `BYPASSRLS`. `FORCE` stays on, and `scripts/forced-rls.test.ts` shows that it does hold an ordinary owner.
- **A 404 right after the deploy.**
  - **What happened:** the first call to the live `/mcp` answered 401, as it should. One about a minute later answered 404, and the next 8 answered 401 again.
  - **Cause:** most likely the new address was still spreading across Cloudflare, but that was never confirmed. No code was changed.

## Reflection

I learned how Hyperdrive pools connections and how row-level security makes the database itself keep each company's rows apart.
The hardest part was the planted bug with no org_id filter, which the data matrix could not catch; I understood it when the query check, running without row-level security, caught it.
Next I want to learn how to add more companies and roles safely in step 07.



