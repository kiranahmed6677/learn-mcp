import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";

const DEMO = "org_demo_stockroom";

/** Runs fn in a transaction that is always rolled back, so tests leave no trace. */
function rolledBack<T>(fn: (c: Client) => Promise<T>): Promise<T> {
  return withClient(async (c) => {
    await c.query("BEGIN");
    try {
      return await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  });
}

async function one<T>(sql: string, params: unknown[] = []): Promise<T> {
  const { rows } = await withClient((c) => c.query(sql, params));
  return rows[0] as T;
}

describe("1NF: one value per cell (migration 0003)", () => {
  it("splits the four packed rows into nine lines", async () => {
    // Scoped to the demo company, because other test files add other companies' rows.
    const r = await one<{ flat: number; lines: number; packed: number }>(
      `SELECT (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat,
              (SELECT count(*)::int FROM staging.order_lines_1nf WHERE org_id = $1) AS lines,
              (SELECT count(*)::int FROM staging.order_lines_1nf WHERE org_id = $1 AND product_name LIKE '%;%') AS packed`,
      [DEMO],
    );
    expect(r.lines).toBe(r.flat - 4 + 9);
    expect(r.packed).toBe(0);
  });
});

describe("3NF: the sales schema (migrations 0004 and 0005)", () => {
  it("stores each customer, product, category and order once", async () => {
    const r = await one<Record<string, number>>(
      `SELECT (SELECT count(*)::int FROM sales.customers  WHERE org_id = $1) AS customers,
              (SELECT count(*)::int FROM sales.categories WHERE org_id = $1) AS categories,
              (SELECT count(*)::int FROM sales.products   WHERE org_id = $1) AS products,
              (SELECT count(*)::int FROM sales.orders     WHERE org_id = $1) AS orders`,
      [DEMO],
    );
    expect(r).toEqual({ customers: 8, categories: 5, products: 12, orders: 305 });
  });

  it("keeps every line and every cent of revenue from the 1NF table", async () => {
    const r = await one<{ lines_1nf: number; lines_3nf: number; rev_1nf: string; rev_3nf: string }>(
      `SELECT (SELECT count(*)::int FROM staging.order_lines_1nf WHERE org_id = $1) AS lines_1nf,
              (SELECT count(*)::int FROM sales.order_items       WHERE org_id = $1) AS lines_3nf,
              (SELECT sum(unit_price * quantity) FROM staging.order_lines_1nf WHERE org_id = $1)::text AS rev_1nf,
              (SELECT sum(unit_price * quantity) FROM sales.order_items       WHERE org_id = $1)::text AS rev_3nf`,
      [DEMO],
    );
    expect(r.lines_3nf).toBe(r.lines_1nf);
    expect(r.rev_3nf).toBe(r.rev_1nf);
  });

  it("gives Bilal Traders exactly one city", async () => {
    const r = await one<{ cities: string[] }>(
      "SELECT array_agg(city) AS cities FROM sales.customers WHERE org_id = $1 AND email = $2",
      [DEMO, "accounts@bilal-traders.example"],
    );
    expect(r.cities).toEqual(["Islamabad"]);
  });

  it("keeps the price paid when the catalog price changes (the copy on purpose)", async () => {
    await rolledBack(async (c) => {
      const before = await c.query(
        `SELECT sum(i.unit_price * i.quantity)::text AS total FROM sales.order_items i
           JOIN sales.products p USING (org_id, product_id) WHERE p.org_id = $1 AND p.name = 'Sugar 5kg'`,
        [DEMO],
      );
      await c.query("UPDATE sales.products SET list_price = list_price * 2 WHERE org_id = $1 AND name = 'Sugar 5kg'", [DEMO]);
      const after = await c.query(
        `SELECT sum(i.unit_price * i.quantity)::text AS total FROM sales.order_items i
           JOIN sales.products p USING (org_id, product_id) WHERE p.org_id = $1 AND p.name = 'Sugar 5kg'`,
        [DEMO],
      );
      expect(after.rows[0].total).toBe(before.rows[0].total);
    });
  });
});

describe("constraints", () => {
  it("refuses an order that points at another company's customer", async () => {
    await rolledBack(async (c) => {
      const { rows } = await c.query("SELECT customer_id FROM sales.customers WHERE org_id = $1 LIMIT 1", [DEMO]);
      // Company org_other has no customer with that id: the key includes org_id.
      await expect(
        c.query("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ('org_other', 'SO-9001', $1, '2026-12-01')", [
          rows[0].customer_id,
        ]),
      ).rejects.toThrow(/foreign key/);
    });
  });

  it("refuses a line for a product of another company", async () => {
    await rolledBack(async (c) => {
      await c.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ('org_other', 1, 'X', 'x@x.example', 'Quetta')");
      await c.query("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ('org_other', 'SO-9001', 1, '2026-12-01')");
      // product_id 1 exists for the demo company, not for org_other.
      await expect(
        c.query("INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ('org_other', 'SO-9001', 1, 1, 1, 1.00)"),
      ).rejects.toThrow(/foreign key/);
    });
  });

  it("refuses a zero quantity and a negative price (CHECK)", async () => {
    await rolledBack(async (c) => {
      await expect(c.query("UPDATE sales.order_items SET quantity = 0 WHERE org_id = $1", [DEMO])).rejects.toThrow(/check constraint/);
    });
    await rolledBack(async (c) => {
      await expect(c.query("UPDATE sales.products SET list_price = -1 WHERE org_id = $1", [DEMO])).rejects.toThrow(/check constraint/);
    });
  });

  it("allows one customer per email within a company, but the same email in another company (UNIQUE)", async () => {
    await rolledBack(async (c) => {
      const insert = "INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'Copy', 'orders@alnoor-mart.example', 'Karachi')";
      await c.query(insert, ["org_other"]); // fine: a different company
      await expect(c.query(insert, [DEMO])).rejects.toThrow(/duplicate key/);
    });
  });
});
