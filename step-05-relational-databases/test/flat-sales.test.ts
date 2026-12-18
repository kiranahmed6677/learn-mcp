import { describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";

// Migration 0002 must load the same spreadsheet on every branch, including the
// problems the next migrations fix. These pin those facts down.
describe("staging.flat_sales (migration 0002)", () => {
  // Scoped to the demo company, because other test files add other companies' rows.
  it("holds a year of order lines for the demo company", async () => {
    const { rows } = await withClient((c) =>
      c.query<{ lines: number; orders: number; first: string; last: string }>(`
        SELECT count(*)::int AS lines, count(DISTINCT order_id)::int AS orders,
               min(order_date)::text AS first, max(order_date)::text AS last
        FROM staging.flat_sales WHERE org_id = 'org_demo_stockroom'`),
    );
    expect(rows[0]).toMatchObject({ orders: 305, first: "2025-12-01" });
    expect(rows[0]!.lines).toBeGreaterThan(500);
    expect(rows[0]!.last <= "2026-11-30").toBe(true);
  });

  it("gives Bilal Traders two cities (the half-finished update)", async () => {
    const { rows } = await withClient((c) =>
      c.query<{ city: string }>(
        "SELECT DISTINCT customer_city AS city FROM staging.flat_sales WHERE customer_email = $1 ORDER BY 1",
        ["accounts@bilal-traders.example"],
      ),
    );
    expect(rows.map((r) => r.city)).toEqual(["Islamabad", "Lahore"]);
  });

  it("has a few cells holding several products (not 1NF)", async () => {
    const { rows } = await withClient((c) =>
      c.query<{ n: number }>("SELECT count(*)::int AS n FROM staging.flat_sales WHERE product_name LIKE '%;%'"),
    );
    expect(rows[0]!.n).toBe(4);
  });
});
