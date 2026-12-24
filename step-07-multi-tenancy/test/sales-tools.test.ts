import { beforeAll, describe, expect, it } from "vitest";
import { QUESTION_NAMES } from "../src/sales/questions";
import { callTool, createTestUser } from "./helpers";

// A member of the demo company, which the migrations load with a year of sales.
let token: string;
beforeAll(async () => {
  ({ token } = await createTestUser("member", "org_demo_stockroom"));
});

describe("describe_schema", () => {
  it("describes the normalized tables with their keys and the company's row counts", async () => {
    const result = await callTool(token, "describe_schema");
    expect(result.isError).toBeFalsy();
    const tables = result.structuredContent.tables as {
      table: string;
      rowsForYourCompany: number;
      primaryKey: string[];
      foreignKeys: { columns: string[]; references: string }[];
    }[];
    expect(tables.map((t) => t.table)).toEqual([
      "sales.customers",
      "sales.categories",
      "sales.products",
      "sales.orders",
      "sales.order_items",
    ]);
    const items = tables.find((t) => t.table === "sales.order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "line_no"]);
    expect(items.foreignKeys).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ columns: ["org_id", "order_id"], references: "sales.orders" }),
        expect.objectContaining({ columns: ["org_id", "product_id"], references: "sales.products" }),
      ]),
    );
    expect(tables.find((t) => t.table === "sales.customers")!.rowsForYourCompany).toBe(8);
  });

  it("can show the flat spreadsheet and the 1NF and 2NF steps", async () => {
    const result = await callTool(token, "describe_schema", { design: "flat" });
    const names = result.structuredContent.tables.map((t: { table: string }) => t.table);
    expect(names).toContain("staging.flat_sales");
    expect(names).toContain("staging.orders_2nf");
  });
});

describe("answer_business_question", () => {
  it.each(QUESTION_NAMES)("answers %s", async (question) => {
    const result = await callTool(token, "answer_business_question", { question });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.rows.length).toBeGreaterThan(0);
  });

  it("adds up to the same revenue the migrations checked", async () => {
    const result = await callTool(token, "answer_business_question", { question: "monthly_revenue" });
    const rows = result.structuredContent.rows as { month: string; revenue: number }[];
    expect(rows).toHaveLength(12);
    expect(Math.round(rows.reduce((sum, r) => sum + r.revenue, 0) * 100) / 100).toBe(15833.4);
  });

  it("respects a date range and a limit", async () => {
    const march = await callTool(token, "answer_business_question", {
      question: "monthly_revenue",
      from: "2026-03-01",
      to: "2026-03-31",
    });
    expect(march.structuredContent.rows.map((r: { month: string }) => r.month)).toEqual(["2026-03"]);

    const top3 = await callTool(token, "answer_business_question", { question: "top_customers", limit: 3 });
    expect(top3.structuredContent.rows).toHaveLength(3);
  });

  it("explains a date range given backwards", async () => {
    const result = await callTool(token, "answer_business_question", {
      question: "monthly_revenue",
      from: "2026-06-01",
      to: "2026-01-01",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Swap them");
  });

  it("refuses a question that isn't on the list, so no SQL can get in", async () => {
    const result = await callTool(token, "answer_business_question", { question: "SELECT * FROM sales.customers" });
    expect(result.isError).toBe(true);
  });
});

describe("compare_designs", () => {
  it("shows the revenue the flat design misses because of packed cells", async () => {
    const result = await callTool(token, "compare_designs", { question: "revenue_by_category" });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent.differences).toBeGreaterThan(0);
    expect(result.structuredContent.anomalies.join(" ")).toContain("4 row(s) of the flat table hold several products");
  });

  it("finds the customer with two cities", async () => {
    const result = await callTool(token, "compare_designs", { question: "customer_cities" });
    const bilal = result.structuredContent.rows.find((r: { key: string }) => r.key === "Bilal Traders");
    expect(bilal).toMatchObject({ flat: "Islamabad, Lahore", normalized: "Islamabad", same: false });
    expect(result.structuredContent.anomalies.join(" ")).toContain("Update anomaly: Bilal Traders");
  });
});
