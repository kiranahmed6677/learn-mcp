# Step 05 notes: relational databases

**Live MCP URL:** _(add after deploy: https://learn-mcp-step-05.kiranahmed-dev.workers.dev/mcp)_

Worker `learn-mcp-step-05`, with its own D1 sign-in database (`learn-mcp-step-05-auth`) and Neon Postgres for business data (project `learn-mcp`, branch `step-05`; `dev` to experiment on; `test` for test runs). The KV notes from steps 2 to 4 are gone.

## Commands

All commands run inside `step-05-relational-databases/`.

| What | Command |
| --- | --- |
| Type-check | `npm run typecheck` |
| Tests (own database per run on the `test` branch) | `npm test` |
| Apply migrations to dev | `npm run db:migrate` |
| Copy the demo data into a company (dev) | `npm run db:seed -- <org-id>` |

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

1. **Deploy and sign up** through Claude or ChatGPT, which creates your company in the step 5 D1.
2. **Find your org id** with this read-only query against the deployed D1, using your sign-up email. It's a `--remote` command, so run it yourself:

   ```powershell
   npx wrangler d1 execute learn-mcp-step-05-auth --remote --command "SELECT o.id, o.name FROM organization o JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId WHERE u.email = 'YOUR_EMAIL'"
   ```

3. **Point the seed at the branch the deployed server uses (`step-05`):** put that branch's connection string in a git-ignored `.dev.vars.step05` as `DATABASE_URL=…`, then run:

   ```powershell
   node --env-file=.dev.vars.step05 scripts/seed-company.ts YOUR_ORG_ID
   ```

The seed is one transaction and safe to run twice: rows that already exist are skipped. On dev, the same thing is `npm run db:seed -- YOUR_ORG_ID`.

## Reflection

_(Three lines in your own words: what I learned, what was hard and how I got past it, what I will learn next on my own.)_
