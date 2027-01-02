import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { orderFormChoices } from "../sales/order-form";
import { requireTenant } from "../tenant/context";
import { readCurrency } from "../tenant/settings";
import { WIDGETS } from "../ui/resources";
import { newOrderSchema, orderFormSchema, type OrderFormData } from "../ui/shapes";
import { databaseError } from "./errors";

// Everything is optional: whatever the user has said so far is filled in.
const inputSchema = z.strictObject({
  customer: newOrderSchema.shape.customer.optional().describe("The customer's full name or email, if the user has said it."),
  items: z
    .array(
      z.strictObject({
        product: newOrderSchema.shape.items.element.shape.product,
        quantity: newOrderSchema.shape.items.element.shape.quantity.default(1).describe("Defaults to 1."),
      }),
    )
    .max(50, { error: "an order can have at most 50 products" })
    .optional()
    .describe("The products and quantities the user has said, if any."),
  orderDate: newOrderSchema.shape.orderDate,
});

export function registerShowOrderForm(server: McpServer): void {
  registerAppTool(
    server,
    "show_order_form",
    {
      title: "Show the order form",
      description:
        "Open a form in which the user enters a new sales order, checks it and saves it. Use this whenever the user wants to add, enter or record an order, even if some details are missing: fill in what they have said and don't ask for the rest first, because the form does. Only when they want to build the order over several messages, or ask for a draft, use add_to_draft instead. Opening it saves nothing. The user saves with the form's own button, so don't call create_order for the same order. To look at orders that exist, use list_orders. Works only in the signed-in user's company.",
      inputSchema,
      outputSchema: orderFormSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: WIDGETS.orderForm.uri } },
    },
    async ({ customer, items = [], orderDate }, ctx) => {
      const currency = readCurrency(ctx); // at the same time as the choices; it never throws
      let choices: Awaited<ReturnType<typeof orderFormChoices>>;
      try {
        choices = await forTenant(ctx, (c, orgId) => orderFormChoices(c, orgId, { customer: customer ?? "", products: items.map((i) => i.product) }));
      } catch (error) {
        return databaseError(requireTenant(ctx), "show_order_form", error, "Try again in a moment.");
      }
      const filledIn: OrderFormData["filledIn"] = { customer: customer ?? null, items, orderDate: orderDate ?? null };
      const text = [
        "The order form is ready. Nothing is saved yet: the user checks the order and saves it in the form.",
        "If the user says that they see no form, ask for the customer, the products and the quantities, repeat them, and use create_order after they agree.",
      ].join(" ");
      return { content: [{ type: "text", text }], structuredContent: { ...choices, filledIn, currency: await currency } };
    },
  );
}
