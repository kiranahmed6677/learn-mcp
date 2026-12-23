import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { withClient } from "../db/client";
import { COUNT_ORDERS_SQL, decodeCursor, encodeCursor, filterParams, LIST_ORDERS_SQL } from "../sales/orders";
import { databaseError, toolError } from "./errors";
import { markdownTable } from "./format";
import { dateRangeProblem, fromDate, toDate } from "./inputs";

const namePart = z
  .string()
  .trim()
  .min(1, { error: "give at least one letter, or leave this filter out" })
  .max(100, { error: "use 100 characters or fewer" });

const inputSchema = z.object({
  from: fromDate,
  to: toDate,
  customer: namePart.optional().describe('Only orders from customers whose name contains this, such as "bilal". Upper or lower case doesn\'t matter.'),
  product: namePart.optional().describe('Only orders with a line for a product whose name contains this, such as "sugar".'),
  limit: z
    .number()
    .int({ error: "use a whole number from 1 to 50" })
    .min(1, { error: "use a limit of at least 1" })
    .max(50, { error: "use a limit of 50 or less, then ask for the next page" })
    .default(20)
    .describe("Orders per page, up to 50. Defaults to 20."),
  cursor: z
    .string()
    .max(500)
    .optional()
    .describe("To get the next page: the nextCursor of the previous result, unchanged, with the same filters. Leave it out for the first page."),
});

const orderSchema = z.object({
  orderId: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.number().int().describe("How many products the order has."),
  total: z.number().describe("The whole order's value at the prices paid, in the company's currency."),
});
const outputSchema = z.object({
  orders: z.array(orderSchema).describe("One page of orders, newest first."),
  matchingOrders: z.number().int().describe("How many orders match the filters, over all pages."),
  nextCursor: z.string().nullable().describe("Pass this as cursor to get the next page. Null on the last page."),
});

export function registerListOrders(server: McpServer): void {
  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "List the company's single orders, newest first, one page at a time, optionally for a date range, a customer or a product. Use this when the user wants to see, find or go through particular orders. The result says how many orders match in total. For totals, trends or rankings, don't page through orders and add them up: use get_sales_summary or answer_business_question. Covers only the signed-in user's company.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ limit, cursor, ...filters }, ctx) => {
      // The company comes from the verified token, never from the arguments.
      const { orgId } = requireIdentity(ctx);
      const problem = dateRangeProblem(filters.from, filters.to);
      if (problem) return toolError(problem);

      const after = cursor === undefined ? null : decodeCursor(cursor, filters);
      if (after && !after.ok) {
        return toolError(
          after.reason === "damaged"
            ? "That cursor isn't valid. Pass nextCursor exactly as the last result gave it, or leave cursor out to start from the first page."
            : "That cursor belongs to a list with other filters. Use the same filters as before, or leave cursor out to start a new list.",
        );
      }

      let rows: z.infer<typeof orderSchema>[], matchingOrders: number;
      try {
        ({ rows, matchingOrders } = await withClient(async (c) => {
          const params = filterParams(orgId, filters);
          const count = await c.query<{ n: number }>(COUNT_ORDERS_SQL, params);
          // One row more than the page, to know whether there is a next page.
          const page = await c.query<z.infer<typeof orderSchema>>(LIST_ORDERS_SQL, [
            ...params,
            after?.date ?? null,
            after?.id ?? null,
            limit + 1,
          ]);
          return { rows: page.rows, matchingOrders: count.rows[0]!.n };
        }));
      } catch (error) {
        return databaseError("list_orders", error, "Try again in a moment.");
      }

      const orders = rows.slice(0, limit);
      const nextCursor = rows.length > limit ? encodeCursor(orders.at(-1)!, filters) : null;
      const text =
        orders.length === 0
          ? after
            ? "No more orders after that page."
            : "No orders match. Try a wider date range, or a shorter part of the name."
          : [
              `${orders.length} of ${matchingOrders} matching order(s), newest first.`,
              markdownTable(orders, limit),
              nextCursor ? `There are more. For the next page, call list_orders with the same filters and cursor: ${nextCursor}` : "This is the last page.",
            ].join("\n\n");
      return { content: [{ type: "text", text }], structuredContent: { orders, matchingOrders, nextCursor } };
    },
  );
}
