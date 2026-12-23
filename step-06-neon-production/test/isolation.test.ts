import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";
import { QUESTION_NAMES } from "../src/sales/questions";
import { callTool, createTestUser } from "./helpers";

const DEMO = "org_demo_stockroom";

describe("tenant isolation: the sales tools", () => {
  // A second company with one order of its own, worth far more than any demo
  // order, so it would stand out in any answer it leaked into.
  const otherOrg = `org_iso_${crypto.randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    await withClient(async (c) => {
      await c.query("BEGIN");
      await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 1, 'Secret Category')", [otherOrg]);
      await c.query("INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) VALUES ($1, 1, 1, 'Secret Product', 99999)", [otherOrg]);
      await c.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Secret Customer', 'secret@other.example', 'Gwadar')", [otherOrg]);
      await c.query("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'SO-1001', 1, '2026-03-14')", [otherOrg]);
      await c.query("INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, 'SO-1001', 1, 1, 1, 99999)", [otherOrg]);
      await c.query("COMMIT");
    });
  });

  afterAll(async () => {
    await withClient(async (c) => {
      for (const table of ["sales.order_items", "sales.orders", "sales.customers", "sales.products", "sales.categories"]) {
        await c.query(`DELETE FROM ${table} WHERE org_id = $1`, [otherOrg]);
      }
    });
  });

  it("a user from a company with no data sees none of the demo company's data", async () => {
    const { token } = await createTestUser("admin"); // a brand-new, empty company

    for (const question of QUESTION_NAMES) {
      const result = await callTool(token, "answer_business_question", { question });
      expect(result.isError, question).toBeFalsy();
      // average_order_value always returns one row of zeros; everything else returns none.
      const rows = result.structuredContent.rows as Record<string, unknown>[];
      if (question === "average_order_value") expect(rows).toEqual([{ orders: 0, revenue: 0, average_order_value: 0, average_lines_per_order: 0 }]);
      else expect(rows, question).toEqual([]);
    }

    const schema = await callTool(token, "describe_schema", { design: "all" });
    for (const t of schema.structuredContent.tables as { table: string; rowsForYourCompany: number }[]) {
      expect(t.rowsForYourCompany, t.table).toBe(0);
    }

    for (const question of ["monthly_revenue", "revenue_by_category", "top_products", "customer_cities"]) {
      const result = await callTool(token, "compare_designs", { question });
      expect(result.structuredContent.rows, question).toEqual([]);
    }
  });

  it("the demo company never sees the other company's order, and the other company sees only its own", async () => {
    const demoUser = await createTestUser("member", DEMO);
    const otherUser = await createTestUser("member", otherOrg);

    const demoTop = await callTool(demoUser.token, "answer_business_question", { question: "top_customers", limit: 50 });
    expect(JSON.stringify(demoTop.structuredContent)).not.toContain("Secret");
    const demoMonths = await callTool(demoUser.token, "answer_business_question", { question: "monthly_revenue" });
    const demoTotal = demoMonths.structuredContent.rows.reduce((s: number, r: { revenue: number }) => s + r.revenue, 0);
    expect(Math.round(demoTotal * 100) / 100).toBe(15833.4);

    const otherTop = await callTool(otherUser.token, "answer_business_question", { question: "top_customers", limit: 50 });
    expect(otherTop.structuredContent.rows).toEqual([{ customer: "Secret Customer", city: "Gwadar", orders: 1, revenue: 99999 }]);

    // Same order id SO-1001 in both companies: each sees only its own.
    const otherLargest = await callTool(otherUser.token, "answer_business_question", { question: "largest_orders", limit: 50 });
    expect(otherLargest.structuredContent.rows).toHaveLength(1);
  });
});

describe("list_company_members is admin-only", () => {
  it("refuses a member with a 403-style error", async () => {
    const { token } = await createTestUser("member");
    const result = await callTool(token, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Forbidden (403)");
  });

  it("lists only the admin's own company", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    const outsider = await createTestUser("admin"); // another company
    const result = await callTool(admin.token, "list_company_members");
    expect(result.isError).toBeFalsy();
    const ids = result.structuredContent.members.map((m: { userId: string }) => m.userId);
    expect(ids).toEqual(expect.arrayContaining([admin.userId, member.userId]));
    expect(ids).not.toContain(outsider.userId);
  });
});
