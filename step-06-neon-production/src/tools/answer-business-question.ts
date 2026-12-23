import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { withClient } from "../db/client";
import { QUESTION_NAMES, QUESTIONS } from "../sales/questions";
import { databaseError, toolError } from "./errors";
import { cellSchema, markdownTable, type Row } from "./format";
import { dateRangeLabel, dateRangeProblem, fromDate, toDate } from "./inputs";

const inputSchema = z.object({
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
        "Answer a question about the user's company's sales from its Stockroom database: revenue by month, average order value, best and slowest products, revenue by category or city, top and inactive customers, largest orders, or sales by weekday. Use this whenever the user asks how sales, products or customers are doing, optionally for a date range. Pick the question that fits; the tool runs a fixed, reviewed query and never takes SQL. For an overview with totals, use get_sales_summary; to see single orders, use list_orders. Results cover only the signed-in user's company.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ question, from, to, limit }, ctx) => {
      // The company comes from the verified token, never from the arguments.
      const { orgId } = requireIdentity(ctx);
      const problem = dateRangeProblem(from, to);
      if (problem) return toolError(problem);

      const q = QUESTIONS[question];
      const params: unknown[] = [orgId, from ?? null, to ?? null];
      if (q.limited) params.push(limit);

      let rows: Row[];
      try {
        ({ rows } = await withClient((c) => c.query<Row>(q.sql, params)));
      } catch (error) {
        return databaseError("answer_business_question", error, "Try again in a moment.");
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
