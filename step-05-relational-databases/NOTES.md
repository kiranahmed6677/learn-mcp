**Live MCP URL:** https://learn-mcp-step-05.kiranahmed-dev.workers.dev/mcp

# Step 05 notes: relational databases

Worker `learn-mcp-step-05` gets its own D1 sign-in database (`learn-mcp-step-05-auth`) and uses Neon Postgres for business data. The Neon project is `learn-mcp` (AWS Singapore), with these branches:
- `step-05`: the deployed server's data
- `dev`: for experiments
- `test`: for test runs

The KV notes from steps 2 to 4 are gone. Steps 01 to 04 stay live beside this one.

## How to run, test and deploy

All commands run inside `step-05-relational-databases/`. Connection strings live only in git-ignored files:

| File | Holds |
| --- | --- |
| `.dev.vars` | `dev` branch (`DATABASE_URL`) and `BETTER_AUTH_SECRET` |
| `.dev.vars.test` | `test` branch (`TEST_DATABASE_URL`) |
| `.dev.vars.step05` | `step-05` branch (`DATABASE_URL`) |

All three use direct connections with `sslmode=verify-full`.

| What | Command |
| --- | --- |
| Install | `npm install` |
| Type-check | `npm run typecheck` |
| Tests (each run creates, migrates and drops its own database on the `test` branch) | `npm test` |
| Run locally (dev branch) | `npm run dev` |
| Apply migrations to dev | `npm run db:migrate` |
| Copy the demo data into a company (dev) | `npm run db:seed -- <org-id>` |

Deploying, in this order:

1. **Migrate the `step-05` branch:** `node --env-file=.dev.vars.step05 scripts/migrate.ts`
2. **Set up the sign-in tables in the deployed D1:** `npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote`
3. **Deploy:** `npx wrangler deploy`
4. **Set the secrets,** each one typed at its prompt and never in a chat: `npx wrangler secret put BETTER_AUTH_SECRET` (a new random value) and `npx wrangler secret put DATABASE_URL` (the `step-05` branch string). Each `secret put` redeploys the Worker by itself.
5. **Sign up** through Claude, find your org id, and seed your company (see "Seed your own company" below).
6. **Check `/mcp`:** `curl.exe -i -X POST https://learn-mcp-step-05.kiranahmed-dev.workers.dev/mcp -H "content-type: application/json" -d "{}"` should answer 401 with a `WWW-Authenticate: Bearer resource_metadata=...` header.

## What was built and why

- **Neon Postgres as the business database, through `pg` (node-postgres).** `pg` is the driver Neon recommends with Hyperdrive, which step 6 adds, so the code barely changes then.
  - `src/db/client.ts` opens one connection per call and always closes it, because a Worker must not keep connections in memory between requests.
  - Every `Client` has an error listener, so a dropped connection is logged instead of crashing the request.
- **Our own migration runner (`scripts/migrate.ts`).** It's one short file of plain SQL.
  - It applies `db/migrations/NNNN_*.sql` in order, each file in its own transaction.
  - It records each file with a checksum in `schema_migrations`, so a file never runs twice and an edited old file is refused.
  - An advisory lock stops two runs from clashing. The same files build every branch.
- **Migrations 0001 to 0005:** the `staging` and `sales` schemas, the flat spreadsheet, and the 1NF, 2NF and 3NF steps (walkthrough below).
- **Three read-only tools.** Each runs fixed SQL for the signed-in user's company only, with the company from `requireIdentity()` and never from tool input. No tool accepts SQL.
  - `describe_schema`: each table's purpose, columns, primary, unique and foreign keys, and the company's row counts. It can show the normalized design, the flat one or both.
  - `answer_business_question`: ten named questions (`monthly_revenue`, `average_order_value`, `top_products`, `slow_products`, `revenue_by_category`, `top_customers`, `revenue_by_city`, `largest_orders`, `inactive_customers`, `sales_by_weekday`), with an optional date range and limit.
  - `compare_designs`: runs a question on the flat spreadsheet and on the normalized tables side by side, and explains the differences (packed cells, a customer with two cities).
- **A seed script (`scripts/seed-company.ts`).** It copies the demo company's data into a real company by org id, in one transaction, and is safe to run twice.
- **Tests that hit real Postgres, not a mock.** A mock can't catch a wrong SQL statement.

## From a spreadsheet to 3NF

The starting point is `staging.flat_sales` (migration 0002): one row per order line, for a year of sales, repeating the customer's name, email and city and the product's name, category and price on every row.

Its three anomalies, shown with queries on dev:

- **Update:** Bilal Traders moved to Islamabad, but only some rows were changed. Its one email shows two cities (20 rows Islamabad, 40 Lahore), and fixing the one fact means rewriting 60 rows.
- **Insert:** a new product or customer can't be added until someone orders, because every row needs an order ID.
- **Delete:** the Thermal Label Printer was sold once. Deleting that order also deletes the only record of its price and category.

### 1NF: one value per cell (migration 0003)

- **Rule:** each cell holds a single value, with no lists or repeating groups.
- **What broke it:** four rows (SO-1302 to SO-1305) packed several products into one row, so `product_name`, `product_category`, `unit_price` and `quantity` held lists such as `12.50; 9.75`.
- **Fix:** `staging.order_lines_1nf` splits each packed row into one line per product and renumbers the lines. Price and quantity become real numbers. The 4 packed rows become 9 lines, so the table has 610 lines in total.

### 2NF: depend on the whole key (migration 0004)

- **Rule:** when the key has several columns, every other column depends on the whole key, not part of it.
- **What broke it:** the key is `(org_id, order_id, line_no)`, but `order_date`, `customer_name`, `customer_email` and `customer_city` depend only on `(org_id, order_id)`. So an order repeated its date and customer on every line, and 20 of Bilal Traders' orders had lines that disagreed about the city.
- **Fix:** `staging.orders_2nf` holds one row per order. `staging.order_lines_2nf` keeps only what depends on the whole key (product, price, quantity) and points to its order with a foreign key.

### 3NF: nothing but the key (migration 0005)

- **Rule:** no column depends on another non-key column.
- **What broke it:** in `orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, not on the order. In `order_lines_2nf`, `product_category` and the catalog price depend on `product_name`, not on the line.
- **Fix:** `sales.customers` and `sales.products` each get their own table, and `sales.orders` and `sales.order_items` point to them by key. `sales.categories` stores each category name once. Strictly, a bare category name isn't a 3NF break, but its own table stops "Beverages" and "Beverage" from both existing.
- **Bilal Traders:** the sheet couldn't say which of its two cities is true. Normalizing only makes room for one answer, so the migration records the confirmed one, Islamabad.
- **Nothing lost:** 610 lines and $15,833.40 of revenue, the same before and after.

### The copy we keep on purpose: `order_items.unit_price`

The catalog price lives in `products.list_price`. In strict 3NF, a line's price would just be read from there. But a sale must keep the price the customer actually paid: when the catalog price changes, last month's invoices and revenue must not change. So `unit_price` is a fact about the sale, copied when the order is placed. A test doubles a catalog price and checks that past revenue stays the same.

### The company in every key (book lesson 19.7)

- **Company in every row and key:** every table has `org_id`, and every primary key starts with it, for example `(org_id, order_id)`.
- **Foreign keys include the company:** for example `(org_id, customer_id) → customers`. An order of company A can't point at a customer of company B, because `(A, that customer_id)` doesn't exist. Tests try it and Postgres refuses.
- **Ids are per company:** they're copied unchanged into another company, because the key always includes `org_id`.

### Constraints

| Kind | Where |
| --- | --- |
| NOT NULL | Every column |
| CHECK | Non-empty names and cities, an email shape, `order_id` like `SO-1234`, `quantity > 0`, `line_no > 0`, prices `>= 0` |
| UNIQUE | One customer per email, one product and one category per name (all per company), each product once per order |
| Foreign keys | Order to customer, item to order (deleted with it), item to product, product to category, all including `org_id` |

## ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "has"
    products   ||--o{ order_items : "sold as"

    customers {
        text org_id PK
        bigint customer_id PK
        text name
        text email "UNIQUE per company"
        text city
    }
    categories {
        text org_id PK
        bigint category_id PK
        text name "UNIQUE per company"
    }
    products {
        text org_id PK
        bigint product_id PK
        bigint category_id FK
        text name "UNIQUE per company"
        numeric list_price "catalog price today"
    }
    orders {
        text org_id PK
        text order_id PK
        bigint customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        text order_id PK
        int line_no PK
        bigint product_id FK
        int quantity "CHECK > 0"
        numeric unit_price "price paid: a copy on purpose"
    }
```

Every foreign key also includes `org_id`, so it points at a row of the same company.

## Seed your own company (after deploy)

The sample data belongs to the demo company `org_demo_stockroom`. To see it when signed in, copy it into your own company:

1. **Sign up** through Claude or ChatGPT, which creates your company in the step 5 D1.
2. **Find your org id** with this read-only query against the deployed D1, using your sign-up email:

   ```powershell
   npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT o.id, o.name FROM organization o JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId WHERE u.email = 'YOUR_EMAIL'"
   ```

3. **Seed the branch the deployed server uses (`step-05`):**

   ```powershell
   node --env-file=.dev.vars.step05 scripts/seed-company.ts YOUR_ORG_ID
   ```

The seed is one transaction and safe to run twice: rows that already exist are skipped. On dev, the same thing is `npm run db:seed -- YOUR_ORG_ID`.

## Test results

**Automated (`npm test`): 75 tests in 11 files, all passing.** The typecheck is clean.

- **The migration runner:** applies files in order, a second run applies nothing, a failing file is fully rolled back, an edited file is refused, and a badly named file is refused.
- **The Worker's connection:** reaches its own test database and sees both schemas, and a failed query doesn't break the next one.
- **The flat sheet and 1NF to 3NF:** a year of data, Bilal Traders' two cities and the 4 packed cells. The same 610 lines and $15,833.40 survive every step, and the price copy holds when a catalog price changes.
- **Constraints:** cross-company foreign keys are refused, and CHECK and UNIQUE work.
- **The seed script:** copies every demo row, adds nothing on a second run, and refuses a malformed id or the demo company itself.
- **The tools:** all ten questions answer, the revenue totals match, date ranges and limits work, and a question that isn't on the list, such as a SQL string, is refused. `describe_schema` reports the right keys, `compare_designs` finds both anomalies, and every tool is marked read-only.
- **Tenant isolation:**
  - A user from an empty company gets no rows from any tool.
  - A second company's order (with the same order ID, SO-1001) never shows up in the demo company's answers, and that company sees only its own order.
  - `list_company_members` stays admin-only.

**Live checks:**

- **Deploy:** `step-05` is migrated with the same data as dev. The deployed Worker has only `AUTH_DB` and `BETTER_AUTH_URL` bound (no KV), and both secrets are set.
- **`/mcp` without a token:** 401 with `WWW-Authenticate: Bearer resource_metadata=...`. The protected-resource and sign-in server metadata both answer 200.
- **Seed:** my company was seeded with 605 flat rows, 5 categories, 12 products, 8 customers, 305 orders and 610 lines.

**Screenshots:**

| File | Shows |
| --- | --- |
| `claude.png` | Claude calling `describe_schema` and explaining the tables, keys and why the company is in every key |
| `claude-business.png` | Claude answering "top 5 products by revenue and each category's share" through `answer_business_question` |
| `claude-two-cities.png` | Claude using `compare_designs` to explain why the old spreadsheet gave Bilal Traders two cities (an update anomaly) and how the `customers` table prevents it |
| `chatgpt.png` | ChatGPT with the Stockroom step 05 connector explaining the 3NF design, asked together with the top 3 customers |
| `chatgpt-business.png` | The rest of that ChatGPT answer: the top 3 customers by all-time revenue from `answer_business_question` (Al-Noor Mart, Karachi, 61 orders, 3,188.40; City Cash & Carry, Faisalabad, 60 orders, 3,113.45; Crescent Grocers, Lahore, 31 orders, 1,838.00) |

## Problems we hit and how we fixed them

- **`pg-cloudflare` in tests ("CloudflareSocket is not a constructor").**
  - **Cause:** `pg` loads its Workers socket with `require("pg-cloudflare")`. That package serves the real code only under the `workerd` condition and an empty file otherwise. `wrangler dev` and deploy pick the real file, but the test runner picked the empty one for `require`.
  - **Fix:** a small test-only Vite plugin in `vitest.config.ts` points `pg-cloudflare` at its real file. It had to sit in the root config, because the Workers pool resolves `require()` through the root config's plugins. Deployed code was never affected.
- **`sslmode` warning.**
  - **Cause:** `pg` warned that `sslmode=require` is treated as `verify-full`, the strict certificate check, and that this will change in pg v9.
  - **Fix:** all connection strings and both `.example` files now say `sslmode=verify-full`, which is what really happens and keeps working after the change.
- **First sign-up failed with "Failed to fetch".**
  - **What happened:** the first try at "Create account" on the live sign-in page failed in the browser. `wrangler tail` was started afterwards, and the second try worked: sign-up, consent and Claude's first `/mcp` calls all ended "Ok", with no errors.
  - **Cause:** unknown, because the failed request happened before the tail was connected. One possible cause is that the page was opened while the secrets were still rolling out, since each `secret put` redeploys the Worker, but that was never confirmed.
  - **Lesson:** start `wrangler tail` before retrying, so the failing request is captured.
- **The city rule for Bilal Traders.**
  - **In 0002:** my first rule for the "half-moved" customer ("even-numbered orders still say Lahore") never fired, because all of Bilal Traders' order numbers happen to be odd. The new `flat-sales` test caught it, and the rule became "order number plus line number is even" before 0002 ever reached dev.
  - **At 2NF:** the result is that 20 orders have lines that disagree about the city, so `orders_2nf` has to choose one per order. It keeps the first line's.
  - **At 3NF:** the migration records the confirmed city, Islamabad, on purpose, because normalizing can't tell which copy was true.
- **Smaller fixes:**
  - **Connections that failed to open:** `connect()` moved inside `try`, so a connection that fails halfway is still closed.
  - **Log noise:** the harmless "socket has been closed" message after we close a connection is no longer logged.
  - **Isolation tests:** the older database tests now count only the demo company, so the isolation test's second company can't upset them.

## Reflection

I learned how to take a messy sales spreadsheet through 1NF, 2NF and 3NF, and why unit_price stays on each order line as a copy on purpose.
The hardest part was the database tests failing with "CloudflareSocket is not a constructor" and setting secrets without breaking the clipboard; I got past it by reading the error with Claude and typing the secret command by hand.
Next I want to learn how Hyperdrive and row-level security in Neon make these tools faster and safer.
