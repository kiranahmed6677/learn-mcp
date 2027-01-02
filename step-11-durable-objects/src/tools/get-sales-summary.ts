import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { requireTenant } from "../tenant/context";
import { readCurrency } from "../tenant/settings";
import { WIDGETS } from "../ui/resources";
import { salesSummarySchema, type SalesSummary } from "../ui/shapes";
import { QUESTIONS } from "../sales/questions";
import { databaseError, toolError } from "./errors";
import { markdownTable, type Row } from "./format";
import { dateRangeLabel, dateRangeProblem, fromDate, toDate } from "./inputs";

const MAX_ROWS = 24;

// Each breakdown reuses a reviewed query of answer_business_question, so the
// two tools can never give different numbers for the same thing.
const BREAKDOWNS = {
  month: { question: QUESTIONS.monthly_revenue, order: "oldest month first" },
  product: { question: QUESTIONS.top_products, order: "highest revenue first" },
  customer: { question: QUESTIONS.top_customers, order: "highest revenue first" },
} as const;

const inputSchema = z.strictObject({
  groupBy: z.enum(["month", "product", "customer"]).describe("What to compare in the chart: month for a trend over time, product or customer for a ranking. A month with no orders is left out, so two rows next to each other may not be two months in a row."),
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

export function registerGetSalesSummary(server: McpServer): void {
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Get a sales summary",
      description:
        "Show the company's sales as a chart, by month, product or customer, with total orders, revenue and average order value. Use this first when the user asks how sales are going, for an overview, for a trend or the best and worst months, or which products or customers bring in the most. For categories, cities, weekdays, slow products, inactive customers or the largest orders, use answer_business_question. To see single orders, use list_orders. If the app shows the chart, don't repeat its numbers: say in a sentence what stands out. Covers only the signed-in user's company.",
      inputSchema,
      outputSchema: salesSummarySchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.salesChart.uri } },
    },
    async ({ groupBy, from, to, limit }, ctx) => {
      const problem = dateRangeProblem(from, to);
      if (problem) return toolError(problem);

      const { question, order } = BREAKDOWNS[groupBy];
      let totals: SalesSummary["totals"], all: Row[];
      const currency = readCurrency(ctx); // at the same time as the totals; it never throws
      try {
        ({ totals, all } = await forTenant(ctx, async (c, orgId) => {
          const params: unknown[] = [orgId, from ?? null, to ?? null];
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
        return databaseError(requireTenant(ctx), "get_sales_summary", error, "Try again in a moment.");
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
        structuredContent: { groupBy, period: { from: from ?? null, to: to ?? null }, totals, rows, moreRows, currency: await currency },
      };
    },
  );
}
