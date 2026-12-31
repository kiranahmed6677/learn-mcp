import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { requireTenant } from "../tenant/context";
import { QUESTION_NAMES, QUESTIONS } from "../sales/questions";
import { databaseError, toolError } from "./errors";
import { cellSchema, markdownTable, type Row } from "./format";
import { dateRangeLabel, dateRangeProblem, fromDate, toDate } from "./inputs";

const inputSchema = z.strictObject({
  question: z
    .enum(QUESTION_NAMES)
    .describe(
      "Which question to answer:\n" +
        QUESTION_NAMES.map((name) => `- ${name}: ${QUESTIONS[name].description}`).join("\n"),
    ),
  from: fromDate,
  to: toDate,
  limit: z
    .number()
    .int({ error: "use a whole number from 1 to 50" })
    .min(1, { error: "use a limit of at least 1" })
    .max(50, { error: "use a limit of 50 or less" })
    .default(10)
    .describe("How many rows for top_products, slow_products, top_customers, largest_orders and inactive_customers. Defaults to 10."),
});

const outputSchema = z.object({
  question: z.enum(QUESTION_NAMES),
  description: z.string().describe("What the rows show."),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  rows: z.array(z.record(z.string(), cellSchema)).describe("The answer, one object per row. Money is in the company's currency."),
});

export function registerAnswerBusinessQuestion(server: McpServer): void {
  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer one specific question about the user's company's sales, as text: slowest products, revenue by category or city, inactive customers, largest orders, sales by weekday, or average order value. Use this for those questions, optionally for a date range. For an overview, a trend by month, or the top products or customers, use get_sales_summary, which draws a chart. To see single orders, use list_orders. Pick the question that fits; the tool runs a fixed, reviewed query and never takes SQL. Results cover only the signed-in user's company.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }, ctx) => {
      const problem = dateRangeProblem(from, to);
      if (problem) return toolError(problem);

      const q = QUESTIONS[question];
      let rows: Row[];
      try {
        ({ rows } = await forTenant(ctx, (c, orgId) =>
          c.query<Row>(q.sql, [orgId, from ?? null, to ?? null, ...(q.limited ? [limit] : [])]),
        ));
      } catch (error) {
        return databaseError(requireTenant(ctx), "answer_business_question", error, "Try again in a moment.");
      }

      const period = { from: from ?? null, to: to ?? null };
      const range = dateRangeLabel(from, to);
      const text =
        rows.length === 0
          ? `${q.description}${range}\n\nNo sales data for this company${range ? " in that period" : ""} yet.`
          : `${q.description}${range}\n\n${markdownTable(rows)}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: { question, description: q.description, period, rows },
      };
    },
  );
}
