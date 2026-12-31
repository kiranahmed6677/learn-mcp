import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { requireTenant } from "../tenant/context";
import { readCurrency } from "../tenant/settings";
import { WIDGETS } from "../ui/resources";
import { ordersPageSchema, type Order } from "../ui/shapes";
import { COUNT_ORDERS_SQL, decodeCursor, encodeCursor, filterParams, LIST_ORDERS_SQL } from "../sales/orders";
import { databaseError, toolError } from "./errors";
import { markdownTable } from "./format";
import { dateRangeProblem, fromDate, toDate } from "./inputs";

const namePart = z
  .string()
  .trim()
  .min(1, { error: "give at least one letter, or leave this filter out" })
  .max(100, { error: "use 100 characters or fewer" });

const inputSchema = z.strictObject({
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

export function registerListOrders(server: McpServer): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "Show single orders in a table, newest first, that the user can page through. Use this when the user wants to see, find or go through particular orders, optionally for a date range, a customer or a product. The result says how many orders match in total. To compare months, products or customers, use get_sales_summary, which draws a chart: never page through orders and add them up. If the app shows the table, don't repeat its rows: say in a sentence what stands out. Covers only the signed-in user's company.",
      inputSchema,
      outputSchema: ordersPageSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      // The page that shows this result. An app without screens ignores it and uses the text.
      _meta: { ui: { resourceUri: WIDGETS.ordersTable.uri } },
    },
    async ({ limit, cursor, ...filters }, ctx) => {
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

      let rows: Order[], matchingOrders: number;
      const currency = readCurrency(ctx); // at the same time as the orders; it never throws
      try {
        ({ rows, matchingOrders } = await forTenant(ctx, async (c, orgId) => {
          const params = filterParams(orgId, filters);
          const count = await c.query<{ n: number }>(COUNT_ORDERS_SQL, params);
          // One row more than the page, to know whether there is a next page.
          const page = await c.query<Order>(LIST_ORDERS_SQL, [
            ...params,
            after?.date ?? null,
            after?.id ?? null,
            limit + 1,
          ]);
          return { rows: page.rows, matchingOrders: count.rows[0]!.n };
        }));
      } catch (error) {
        return databaseError(requireTenant(ctx), "list_orders", error, "Try again in a moment.");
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
      return { content: [{ type: "text", text }], structuredContent: { orders, matchingOrders, nextCursor, currency: await currency } };
    },
  );
}
