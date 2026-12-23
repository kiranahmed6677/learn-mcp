import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { withClient } from "../db/client";
import { QUESTIONS } from "../sales/questions";
import { databaseError, toolError } from "./errors";
import { cellSchema, markdownTable, type Row } from "./format";
import { dateRangeLabel, dateRangeProblem, fromDate, toDate } from "./inputs";

const MAX_ROWS = 24;

// Each breakdown reuses a reviewed query of answer_business_question, so the
// two tools can never give different numbers for the same thing.
const BREAKDOWNS = {
  month: { question: QUESTIONS.monthly_revenue, order: "oldest month first" },
  product: { question: QUESTIONS.top_products, order: "highest revenue first" },
  customer: { question: QUESTIONS.top_customers, order: "highest revenue first" },
} as const;

const inputSchema = z.object({
  groupBy: z.enum(["month", "product", "customer"]).describe("How to break the totals down."),
  from: fromDate,
  to: toDate,
  limit: z
    .number()
    .int({ error: `use a whole number from 1 to ${MAX_ROWS}` })
    .min(1, { error: "use a limit of at least 1" })
    .max(MAX_ROWS, { error: `use a limit of ${MAX_ROWS} or less` })
    .default(12)
    .describe(`Rows in the breakdown, up to ${MAX_ROWS}: the latest months, or the products or customers with the highest revenue. Defaults to 12. The totals always cover everything.`),
});

const totalsSchema = z.object({ orders: z.number().int(), revenue: z.number(), averageOrderValue: z.number() });
const outputSchema = z.object({
  groupBy: z.enum(["month", "product", "customer"]),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  totals: totalsSchema.describe("The whole period, including rows left out below. Money is in the company's currency."),
  rows: z.array(z.record(z.string(), cellSchema)).describe("One object per month, product or customer."),
  moreRows: z.boolean().describe("True when the breakdown was cut off at the limit."),
});

export function registerGetSalesSummary(server: McpServer): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Get a sales summary",
      description:
        "Get the company's total orders, revenue and average order value for a period, together with a breakdown by month, product or customer. Use this first when the user asks for an overview, a report or 'how are sales'. For anything else, such as categories, cities, weekdays, slow products, inactive customers or the largest orders, use answer_business_question; to see single orders, use list_orders. Covers only the signed-in user's company.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ groupBy, from, to, limit }, ctx) => {
      // The company comes from the verified token, never from the arguments.
      const { orgId } = requireIdentity(ctx);
      const problem = dateRangeProblem(from, to);
      if (problem) return toolError(problem);

      const { question, order } = BREAKDOWNS[groupBy];
      const params: unknown[] = [orgId, from ?? null, to ?? null];
      let totals: z.infer<typeof totalsSchema>, all: Row[];
      try {
        ({ totals, all } = await withClient(async (c) => {
          const sums = await c.query<{ orders: number; revenue: number; average_order_value: number }>(
            QUESTIONS.average_order_value.sql,
            params,
          );
          // One row more than the limit, to know whether something was left out.
          const breakdown = await c.query<Row>(question.sql, question.limited ? [...params, limit + 1] : params);
          const { orders, revenue, average_order_value } = sums.rows[0]!;
          return { totals: { orders, revenue, averageOrderValue: average_order_value }, all: breakdown.rows };
        }));
      } catch (error) {
        return databaseError("get_sales_summary", error, "Try again in a moment.");
      }

      const moreRows = all.length > limit;
      // Months come oldest first and all at once, so keep the latest ones.
      const rows = groupBy === "month" ? all.slice(-limit) : all.slice(0, limit);
      const range = dateRangeLabel(from, to);
      const text =
        totals.orders === 0
          ? `No sales data for this company${range ? ` in that period${range}` : ""} yet.`
          : [
              `Sales by ${groupBy}${range}: ${totals.orders} order(s), revenue ${totals.revenue.toFixed(2)}, average order ${totals.averageOrderValue.toFixed(2)}.`,
              markdownTable(rows, MAX_ROWS),
              moreRows
                ? `Only ${groupBy === "month" ? "the latest" : "the top"} ${rows.length} are shown, ${order}; the totals above cover all of them.`
                : `All of them are shown, ${order}.`,
            ].join("\n\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: { groupBy, period: { from: from ?? null, to: to ?? null }, totals, rows, moreRows },
      };
    },
  );
}
