import type { McpServer } from "@modelcontextprotocol/server";
import { forTenant } from "../db/client";
import { requireTenant } from "../tenant/context";
import { createOrder, type CreateOrderResult } from "../sales/create-order";
import { createdOrderSchema, newOrderSchema, ORDER_REFUSED } from "../ui/shapes";
import { databaseError, toolError } from "./errors";
import { markdownTable } from "./format";
import { writeLimit } from "./write-limit";

export function registerCreateOrder(server: McpServer): void {
  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Save a new sales order for an existing customer directly, without a form, at today's catalog prices. When the user wants to enter an order, use show_order_form instead; use this only when the user says they see no form, or asks you to save it without one. Never call it for an order that is in an open form, or it is recorded twice. For a draft, use submit_draft. This writes to the company's real sales data, so first show the user the customer, products, quantities and date, and call it only after they agree. Call it once per order: every call creates another order. If it fails without a clear reason, check list_orders before trying again. It can't add customers or products, change prices, or edit an existing order. Works only in the signed-in user's company.",
      inputSchema: newOrderSchema,
      outputSchema: createdOrderSchema,
      // It adds a row and changes nothing that exists, so it isn't destructive.
      // Calling it twice makes two orders, so it isn't idempotent.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, items, orderDate }, ctx) => {
      const limited = await writeLimit(ctx, "create_order");
      if (limited) return limited;

      const order = { customer, items, orderDate: orderDate ?? new Date().toISOString().slice(0, 10) };

      let result: CreateOrderResult;
      try {
        result = await forTenant(ctx, (c, orgId) => createOrder(c, orgId, order), { write: true });
      } catch (error) {
        return databaseError(
          requireTenant(ctx),
          "create_order",
          error,
          "The order was most likely not saved. Look for it with list_orders before trying again, so it isn't recorded twice.",
        );
      }

      if (!result.ok) {
        const { ok: _, ...why } = result;
        // The order form reads the reason from _meta; the model reads the text.
        return { ...toolError(`${explainRefusal(result, customer)} Nothing was saved.`), _meta: { [ORDER_REFUSED]: why } };
      }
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
export function explainRefusal(result: Extract<CreateOrderResult, { ok: false }>, customer: string): string {
  switch (result.reason) {
    case "no customer":
      return `There is no customer "${customer}" in your company's data. Use the exact email or full name; list_orders with part of the name shows how it is written.`;
    case "several customers":
      return `Several customers are called "${customer}". Use the customer's email instead.`;
    case "no products":
      return `Not in your company's catalog: ${result.missing.map((m) => `"${m}"`).join(", ")}. Use the exact product name; answer_business_question with slow_products and limit 50 lists the products.`;
  }
}
