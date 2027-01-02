import { beforeAll, describe, expect, it } from "vitest";
import { encodeCursor } from "../src/sales/orders";
import { asOwner, callTool, createTestUser } from "./helpers";
import { addCompany } from "./two-companies";

const DEMO = "org_demo_stockroom";
type Order = { orderId: string; orderDate: string; customer: string; lines: number; total: number };

let token: string;
beforeAll(async () => {
  ({ token } = await createTestUser("member", DEMO));
});

/** Follows nextCursor to the end and returns every page. */
async function allPages(user: string, args: Record<string, unknown>): Promise<Order[][]> {
  const pages: Order[][] = [];
  let cursor: string | null | undefined;
  do {
    const result = await callTool(user, "list_orders", { ...args, ...(cursor ? { cursor } : {}) });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    pages.push(result.structuredContent.orders);
    cursor = result.structuredContent.nextCursor;
  } while (cursor && pages.length < 100);
  return pages;
}

const sum = (orders: Order[]) => Math.round(orders.reduce((s, o) => s + o.total, 0) * 100) / 100;

describe("list_orders", () => {
  it("pages through every order once, newest first, and adds up to the known revenue", async () => {
    const pages = await allPages(token, { limit: 50 });
    const orders = pages.flat();
    expect(pages.map((p) => p.length)).toEqual([50, 50, 50, 50, 50, 50, 5]);
    expect(new Set(orders.map((o) => o.orderId)).size).toBe(305);
    expect(orders.map((o) => o.orderDate)).toEqual(orders.map((o) => o.orderDate).sort().reverse());
    expect(sum(orders)).toBe(15833.4);
  });

  it("doesn't lose or repeat an order when a page ends in the middle of a day", async () => {
    // Three orders on one day and pages of one: every page ends inside that day.
    const orgId = `org_pages_${crypto.randomUUID().slice(0, 8)}`;
    const user = await createTestUser("member", orgId);
    const add = (id: string, date: string) =>
      asOwner((c) => c.query("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, 1, $3)", [orgId, id, date]));
    await asOwner((c) =>
      c.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Page Mart', 'p@page.example', 'Multan')", [orgId]),
    );
    for (const id of ["SO-1", "SO-2", "SO-3"]) await add(id, "2026-05-05");

    const first = await callTool(user.token, "list_orders", { limit: 1 });
    expect(first.structuredContent.orders[0].orderId).toBe("SO-3");
    // A new order arrives between two pages. It must not push SO-3 onto page 2.
    await add("SO-4", "2026-06-01");
    const second = await callTool(user.token, "list_orders", { limit: 1, cursor: first.structuredContent.nextCursor });
    expect(second.structuredContent.orders[0].orderId).toBe("SO-2");
    const third = await callTool(user.token, "list_orders", { limit: 1, cursor: second.structuredContent.nextCursor });
    expect(third.structuredContent.orders[0].orderId).toBe("SO-1");
    expect(third.structuredContent.nextCursor).toBeNull();
  });

  it("filters by date, by part of a customer's name and by product", async () => {
    const march = await callTool(token, "list_orders", { from: "2026-03-01", to: "2026-03-31", limit: 50 });
    expect(march.structuredContent.orders.length).toBeGreaterThan(0);
    for (const o of march.structuredContent.orders as Order[]) expect(o.orderDate).toMatch(/^2026-03-/);

    const bilal = await callTool(token, "list_orders", { customer: "BILAL", limit: 50 });
    expect(new Set(bilal.structuredContent.orders.map((o: Order) => o.customer))).toEqual(new Set(["Bilal Traders"]));

    // The Thermal Label Printer was sold exactly once.
    const printer = await callTool(token, "list_orders", { product: "thermal label" });
    expect(printer.structuredContent.matchingOrders).toBe(1);
    expect(printer.structuredContent.orders).toHaveLength(1);
  });

  it("treats % and _ in a filter as plain text, not as wildcards", async () => {
    const result = await callTool(token, "list_orders", { customer: "%" });
    expect(result.structuredContent.matchingOrders).toBe(0);
  });

  it("explains a damaged cursor and a cursor used with other filters", async () => {
    const good = encodeCursor({ orderDate: "2026-03-01", orderId: "SO-1001" }, {});
    for (const cursor of ["not-a-cursor", good.slice(0, -10), Buffer.from('{"date":"2026-03-01"}').toString("base64url")]) {
      const damaged = await callTool(token, "list_orders", { cursor });
      expect(damaged.isError, cursor).toBe(true);
      expect(damaged.content[0].text).toContain("leave cursor out");
    }
    const other = await callTool(token, "list_orders", { cursor: good, customer: "bilal" });
    expect(other.isError).toBe(true);
    expect(other.content[0].text).toContain("other filters");
  });

  it("refuses more than 50 orders, a backwards range and a day that doesn't exist", async () => {
    expect((await callTool(token, "list_orders", { limit: 51 })).isError).toBe(true);
    expect((await callTool(token, "list_orders", { from: "2026-06-01", to: "2026-01-01" })).content[0].text).toContain("Swap them");
    expect((await callTool(token, "list_orders", { from: "2026-02-30" })).content[0].text).toContain("real calendar date");
  });
});

describe("get_sales_summary", () => {
  it.each(["month", "product", "customer"])("totals by %s match the known revenue", async (groupBy) => {
    const { structuredContent: s } = await callTool(token, "get_sales_summary", { groupBy, limit: 24 });
    expect(s.totals).toEqual({ orders: 305, revenue: 15833.4, averageOrderValue: 51.91 });
    expect(s.moreRows).toBe(false);
    const rows = s.rows as { revenue: number }[];
    expect(Math.round(rows.reduce((total, r) => total + r.revenue, 0) * 100) / 100).toBe(15833.4);
  });

  it("keeps the latest months or the top products when it cuts rows off, and says so", async () => {
    const months = await callTool(token, "get_sales_summary", { groupBy: "month", limit: 2 });
    expect(months.structuredContent.rows.map((r: { month: string }) => r.month)).toEqual(["2026-10", "2026-11"]);
    expect(months.structuredContent.moreRows).toBe(true);
    // The totals still cover the whole year.
    expect(months.structuredContent.totals.orders).toBe(305);

    const products = await callTool(token, "get_sales_summary", { groupBy: "product", limit: 3 });
    expect(products.structuredContent.rows).toHaveLength(3);
    expect(products.content[0].text).toContain("Only the top 3");
  });

  it("leaves out a month with no orders, as its description says", async () => {
    const { token, orgId } = await createTestUser("admin");
    await addCompany(orgId, "ours"); // orders in January and February
    await callTool(token, "create_order", { customer: "North Mart", items: [{ product: "Tea", quantity: 1 }], orderDate: "2026-04-12" });
    const { rows } = (await callTool(token, "get_sales_summary", { groupBy: "month" })).structuredContent;
    expect(rows.map((r: { month: string }) => r.month).sort()).toEqual(["2026-01", "2026-02", "2026-04"]);
  });

  it("agrees with list_orders for one month", async () => {
    const range = { from: "2026-03-01", to: "2026-03-31" };
    const summary = await callTool(token, "get_sales_summary", { groupBy: "month", ...range });
    const orders = (await allPages(token, { ...range, limit: 50 })).flat();
    expect(summary.structuredContent.totals.orders).toBe(orders.length);
    expect(summary.structuredContent.totals.revenue).toBe(sum(orders));
  });
});
