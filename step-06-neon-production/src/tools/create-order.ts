import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { inTransaction, withClient } from "../db/client";
import { createOrder, type CreateOrderResult } from "../sales/create-order";
import { databaseError, toolError } from "./errors";
import { markdownTable } from "./format";
import { isoDate } from "./inputs";

const name = (what: string) =>
  z.string().trim().min(1, { error: `give the ${what}` }).max(200, { error: "use 200 characters or fewer" });

// "Today" depends on where the user is. The earliest time zone is 14 hours
// ahead of UTC, so a date is only in the future if it is in the future there too.
const latestToday = () => new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);

const inputSchema = z.object({
  customer: name("customer's email or full name").describe(
    "The customer's email (best, because it is unique) or full name, as it is in the database. The customer must already exist.",
  ),
  items: z
    .array(
      z.object({
        product: name("product's full name").describe("The product's full name, as it is in the catalog."),
        quantity: z
          .number()
          .int({ error: "use a whole number" })
          .min(1, { error: "use a quantity of at least 1" })
          .max(10_000, { error: "use a quantity of 10000 or less" }),
      }),
    )
    .min(1, { error: "an order needs at least one product" })
    .max(50, { error: "an order can have at most 50 products" })
    .refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, {
      error: "the same product is listed twice: list it once and add the quantities together",
    })
    .describe("The products ordered, each one once. Prices come from the catalog, so there is no price to give."),
  orderDate: isoDate
    .refine((d) => d <= latestToday(), { error: "an order can't be dated in the future" })
    .optional()
    .describe("The day of the order (YYYY-MM-DD). Leave it out for today (UTC)."),
});

const outputSchema = z.object({
  orderId: z.string().describe("The new order's number."),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number() })),
  total: z.number().describe("The order's value, in the company's currency."),
});

export function registerCreateOrder(server: McpServer): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Record a new sales order for an existing customer, at today's catalog prices. This writes to the company's real sales data, so first show the user the customer, products, quantities and date, and call it only after they agree. Call it once per order: every call creates another order. If it fails without a clear reason, check list_orders before trying again. It can't add customers or products, change prices, or edit an existing order. Works only in the signed-in user's company.",
      inputSchema,
      outputSchema,
      // It adds a row and changes nothing that exists, so it isn't destructive.
      // Calling it twice makes two orders, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, items, orderDate }, ctx) => {
      // The company comes from the verified token, never from the arguments.
      const { orgId } = requireIdentity(ctx);
      const order = { customer, items, orderDate: orderDate ?? new Date().toISOString().slice(0, 10) };

      let result: CreateOrderResult;
      try {
        result = await withClient((c) => inTransaction(c, () => createOrder(c, orgId, order)));
      } catch (error) {
        return databaseError(
          "create_order",
          error,
          "The order was most likely not saved. Look for it with list_orders before trying again, so it isn't recorded twice.",
        );
      }

      if (!result.ok) return toolError(`${explain(result, customer)} Nothing was saved.`);
      const { orderId, orderDate: date, customer: customerName, lines, total } = result.order;
      const text = [
        `Order ${orderId} saved for ${customerName}, dated ${date}. Total ${total.toFixed(2)}.`,
        markdownTable(lines, 50),
      ].join("\n\n");
      return { content: [{ type: "text", text }], structuredContent: { ...result.order } };
    },
  );
}

// These say "in your company's data" and no more, so the answer is the same
// whether a name doesn't exist at all or belongs to another company.
function explain(result: Extract<CreateOrderResult, { ok: false }>, customer: string): string {
  switch (result.reason) {
    case "no customer":
      return `There is no customer "${customer}" in your company's data. Use the exact email or full name; list_orders with part of the name shows how it is written.`;
    case "several customers":
      return `Several customers are called "${customer}". Use the customer's email instead.`;
    case "no products":
      return `Not in your company's catalog: ${result.missing.map((m) => `"${m}"`).join(", ")}. Use the exact product name; answer_business_question with slow_products and limit 50 lists the products.`;
  }
}
