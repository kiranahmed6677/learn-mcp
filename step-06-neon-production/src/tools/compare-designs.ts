import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { withClient } from "../db/client";
import { databaseError } from "./errors";
import { markdownTable } from "./format";

// Each question has two fixed queries: one over the flat spreadsheet
// (staging.flat_sales) and one over the normalized sales tables. Both return
// rows of (key, value) for the signed-in company ($1), so we can line them up.
//
// The flat queries do what a spreadsheet formula would: they can only add up
// cells holding one number, so rows like '12.50; 9.75' are left out.
const FLAT_CLEAN = `
  WITH clean AS (
    SELECT *, unit_price::numeric * quantity::numeric AS amount
    FROM staging.flat_sales
    WHERE org_id = $1 AND position(';' IN unit_price) = 0 AND position(';' IN quantity) = 0
  )`;

// Orders made with create_order never were in the spreadsheet. Leave them out
// here, or the two designs would seem to disagree about them.
const NORMALIZED_LINES = `
  WITH lines AS (
    SELECT o.order_date, i.product_id, i.quantity * i.unit_price AS amount
    FROM sales.orders o
    JOIN sales.order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND EXISTS (SELECT 1 FROM staging.flat_sales f WHERE f.org_id = $1 AND f.order_id = o.order_id)
  )`;

const COMPARISONS = {
  monthly_revenue: {
    description: "Revenue for each month.",
    money: true,
    flat: `${FLAT_CLEAN} SELECT to_char(order_date, 'YYYY-MM') AS key, round(sum(amount), 2)::float8 AS value FROM clean GROUP BY 1`,
    normalized: `${NORMALIZED_LINES} SELECT to_char(order_date, 'YYYY-MM') AS key, round(sum(amount), 2)::float8 AS value FROM lines GROUP BY 1`,
  },
  revenue_by_category: {
    description: "Revenue for each product category.",
    money: true,
    flat: `${FLAT_CLEAN} SELECT product_category AS key, round(sum(amount), 2)::float8 AS value FROM clean GROUP BY 1`,
    normalized: `${NORMALIZED_LINES}
      SELECT c.name AS key, round(sum(l.amount), 2)::float8 AS value
      FROM lines l
      JOIN sales.products p ON p.org_id = $1 AND p.product_id = l.product_id
      JOIN sales.categories c ON c.org_id = $1 AND c.category_id = p.category_id
      GROUP BY 1`,
  },
  top_products: {
    description: "Revenue for each product.",
    money: true,
    flat: `${FLAT_CLEAN} SELECT product_name AS key, round(sum(amount), 2)::float8 AS value FROM clean GROUP BY 1`,
    normalized: `${NORMALIZED_LINES}
      SELECT p.name AS key, round(sum(l.amount), 2)::float8 AS value
      FROM lines l JOIN sales.products p ON p.org_id = $1 AND p.product_id = l.product_id
      GROUP BY 1`,
  },
  customer_cities: {
    description: "The city recorded for each customer.",
    money: false,
    flat: `SELECT customer_name AS key, string_agg(DISTINCT customer_city, ', ' ORDER BY customer_city) AS value
           FROM staging.flat_sales WHERE org_id = $1 GROUP BY 1`,
    normalized: `SELECT name AS key, city AS value FROM sales.customers WHERE org_id = $1`,
  },
} as const;

type ComparisonName = keyof typeof COMPARISONS;
const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

const STATS_SQL = `
  SELECT count(*)::int AS rows,
         count(*) FILTER (WHERE position(';' IN unit_price) > 0 OR position(';' IN quantity) > 0)::int AS packed_rows,
         (SELECT count(*)::int FROM sales.customers WHERE org_id = $1) AS customers
  FROM staging.flat_sales WHERE org_id = $1`;

const valueSchema = z.union([z.number(), z.string(), z.null()]);
const inputSchema = z.object({
  question: z
    .enum(COMPARISON_NAMES)
    .describe(
      "What to compare:\n" + COMPARISON_NAMES.map((name) => `- ${name}: ${COMPARISONS[name].description}`).join("\n"),
    ),
});
const outputSchema = z.object({
  question: z.enum(COMPARISON_NAMES),
  description: z.string(),
  rows: z.array(
    z.object({ key: z.string(), flat: valueSchema, normalized: valueSchema, same: z.boolean() }),
  ).describe("One row per month, category, product or customer: the flat design's answer next to the normalized one."),
  differences: z.number().int().describe("How many rows disagree."),
  anomalies: z.array(z.string()).describe("Why the designs disagree, in plain words."),
});

type KeyValue = { key: string; value: number | string | null };

export function registerCompareDesigns(server: McpServer): void {
  server.registerTool(
    "compare_designs",
    {
      title: "Compare the flat and normalized designs",
      description:
        "Run the same question against the original flat sales spreadsheet and against the normalized (3NF) tables, side by side, and explain where and why they disagree (several products in one cell, a customer with two cities, and so on). Use this when the user asks why the database was normalized, what was wrong with the old spreadsheet, or why a number differs between the two. It compares only the orders that were in the spreadsheet, so newer orders are left out. For everyday sales questions, use answer_business_question instead. Covers only the signed-in user's company.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question }, ctx) => {
      const { orgId } = requireIdentity(ctx);
      const cmp = COMPARISONS[question];

      let flat: KeyValue[], normalized: KeyValue[], stats: { rows: number; packed_rows: number; customers: number };
      try {
        ({ flat, normalized, stats } = await withClient(async (c) => ({
          flat: (await c.query<KeyValue>(cmp.flat, [orgId])).rows,
          normalized: (await c.query<KeyValue>(cmp.normalized, [orgId])).rows,
          stats: (await c.query<typeof stats>(STATS_SQL, [orgId])).rows[0]!,
        })));
      } catch (error) {
        return databaseError("compare_designs", error, "Try again in a moment.");
      }

      // Line the two answers up by key; a key only one design knows gets null on the other side.
      const keys = [...new Set([...normalized.map((r) => r.key), ...flat.map((r) => r.key)])].sort();
      const flatBy = new Map(flat.map((r) => [r.key, r.value]));
      const normalizedBy = new Map(normalized.map((r) => [r.key, r.value]));
      const rows = keys.map((key) => {
        const f = flatBy.get(key) ?? null;
        const n = normalizedBy.get(key) ?? null;
        return { key, flat: f, normalized: n, same: f === n };
      });
      const differences = rows.filter((r) => !r.same).length;

      const anomalies: string[] = [];
      if (cmp.money && stats.packed_rows > 0) {
        const sum = (list: KeyValue[]) => list.reduce((total, r) => total + Number(r.value ?? 0), 0);
        const missing = Math.round((sum(normalized) - sum(flat)) * 100) / 100;
        anomalies.push(
          `${stats.packed_rows} row(s) of the flat table hold several products in one cell (such as "12.50; 9.75"), which breaks first normal form. A spreadsheet total can't add those cells, so the flat design leaves out ${missing.toFixed(2)} of revenue.`,
        );
      }
      if (question === "customer_cities") {
        for (const r of rows.filter((r) => typeof r.flat === "string" && r.flat.includes(","))) {
          anomalies.push(
            `Update anomaly: ${r.key} shows ${r.flat} in the flat table, because the city is repeated on every row and only some rows were changed. The normalized customers table stores one city: ${r.normalized}.`,
          );
        }
        if (stats.rows > 0) {
          anomalies.push(
            `The flat table repeats each customer's name, email and city on every one of its ${stats.rows} rows; the normalized design stores them once per customer (${stats.customers} rows).`,
          );
        }
      }
      if (rows.length === 0) anomalies.push("This company has no orders from the old spreadsheet, so there is nothing to compare.");
      else if (anomalies.length === 0) anomalies.push("Both designs give the same answer for this question.");

      const text = [
        `${cmp.description} Flat spreadsheet vs normalized tables: ${differences} of ${rows.length} row(s) differ.`,
        markdownTable(rows.filter((r) => !r.same).map(({ key, flat: f, normalized: n }) => ({ key, flat: f, normalized: n }))),
        ...anomalies.map((a) => `- ${a}`),
      ].join("\n\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: { question, description: cmp.description, rows, differences, anomalies },
      };
    },
  );
}
