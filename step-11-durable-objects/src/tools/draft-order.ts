import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { createOrder, type CreateOrderResult } from "../sales/create-order";
import type { Draft, SubmitStart } from "../state/user-state";
import { requireTenant } from "../tenant/context";
import { userState } from "../tenant/user-state";
import { createdOrderSchema, MAX_ORDER_ITEMS, newOrderSchema } from "../ui/shapes";
import { explainRefusal } from "./create-order";
import { databaseError, logToolError, toolError } from "./errors";
import { markdownTable } from "./format";
import { writeLimit } from "./write-limit";

// An order built over several messages. The draft is in the user's own Durable
// Object, and becomes a real order in Neon only with submit_draft.

const order = newOrderSchema.shape;

const addInput = z
  .strictObject({
    customer: order.customer.optional().describe("The customer's email (best, because it is unique) or full name. Replaces the one in the draft."),
    items: z
      .array(
        z.strictObject({
          product: order.items.element.shape.product,
          quantity: z
            .number()
            .int({ error: "use a whole number" })
            .min(0, { error: "use 0 to take the product out, or a quantity of at least 1" })
            .max(10_000, { error: "use a quantity of 10000 or less" })
            .describe("The product's new total in the draft, not the number to add. 0 takes the product out."),
        }),
      )
      .min(1, { error: "give at least one product, or leave items out" })
      .max(MAX_ORDER_ITEMS, { error: `an order can have at most ${MAX_ORDER_ITEMS} products` })
      .refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, {
        error: "the same product is listed twice: list it once, with its total quantity",
      })
      .optional()
      .describe("Only the products to add or change. The others stay as they are."),
    orderDate: order.orderDate.describe("The day of the order (YYYY-MM-DD). If it is never given, the order gets the day it is submitted (UTC)."),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined), { error: "give a customer, items or an orderDate" });

const draftOutput = z.object({
  draft: z
    .object({
      customer: z.string().nullable().describe("Null when it isn't given yet."),
      orderDate: z.string().nullable().describe("Null means the day it is submitted."),
      items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
      submitNotConfirmed: z.boolean().describe("True when a submit was started and its result isn't known. Call submit_draft again to finish it."),
    })
    .nullable()
    .describe("Null when there is no draft."),
});

const submitOutput = createdOrderSchema.extend({
  alreadySaved: z.boolean().describe("True when an earlier submit of this draft had already saved the order. No second order was made."),
});

const FINISH_FIRST =
  "This draft was submitted, and the result isn't known yet, so it can't be changed or cleared now. Call submit_draft again first: it never saves the same draft twice.";

export function registerDraftOrder(server: McpServer): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Start the user's draft order, or change it, when they build an order over several messages or ask for a draft. Give only what is new: a customer, products or a date. A quantity is the product's new total, not the number to add: if the draft has 3 and the user wants 2 more, send 5 (view_draft shows what is there). Nothing is saved as an order until submit_draft. Names are checked only then. Each user has one draft, and it is the same in every chat and app. It is deleted after 24 hours without a change.",
      inputSchema: addInput,
      outputSchema: draftOutput,
      // It can replace a quantity or the customer, so it doesn't only add. Totals
      // make it idempotent: the same call twice leaves the same draft.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (changes, ctx) => {
      const limited = await writeLimit(ctx, "add_to_draft");
      if (limited) return limited;
      try {
        const result = await userState(ctx).updateDraft(changes);
        if (result.ok) return showDraft(result.draft);
        return toolError(result.reason === "submitting" ? FINISH_FIRST : `An order can have at most ${MAX_ORDER_ITEMS} products. The draft wasn't changed. Submit it, and start another for the rest.`);
      } catch (error) {
        logToolError(requireTenant(ctx), "add_to_draft", error);
        return toolError("The draft couldn't be reached. Try the same call again: it is safe to repeat.");
      }
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show the user's draft order: the customer, products, quantities and date so far. Use it before you change a quantity, and to let the user check the draft before submit_draft. It has no prices, because they are set when the order is saved. For saved orders, use list_orders.",
      inputSchema: z.strictObject({}),
      outputSchema: draftOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_, ctx) => {
      try {
        return showDraft(await userState(ctx).readDraft());
      } catch (error) {
        logToolError(requireTenant(ctx), "view_draft", error);
        return toolError("The draft couldn't be reached. Try again in a moment.");
      }
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description:
        "Delete the user's whole draft order. It can't be brought back, so call it only when the user asks to drop the draft. To take out one product, use add_to_draft with quantity 0. It never touches a saved order.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ cleared: z.boolean().describe("False when there was no draft.") }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (_, ctx) => {
      const limited = await writeLimit(ctx, "clear_draft");
      if (limited) return limited;
      try {
        const result = await userState(ctx).clearDraft();
        if (result === "submitting") return toolError(FINISH_FIRST);
        const cleared = result === "cleared";
        return { content: [{ type: "text", text: cleared ? "The draft is cleared." : "There was no draft to clear." }], structuredContent: { cleared } };
      } catch (error) {
        logToolError(requireTenant(ctx), "clear_draft", error);
        return toolError("The draft couldn't be reached. Try the same call again: it is safe to repeat.");
      }
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Save the user's draft as a real sales order, at today's catalog prices, and clear the draft. This writes to the company's sales data, so first show the user the draft and call it only after they agree. One draft becomes one order at most: if the result is unclear, call it again. Don't use create_order for the same order. Works only in the signed-in user's company.",
      inputSchema: z.strictObject({}),
      outputSchema: submitOutput,
      // It adds an order, and the draft it clears lives on in that order, so
      // nothing is lost. Calling it again for the same draft adds nothing.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (_, ctx) => {
      const limited = await writeLimit(ctx, "submit_draft");
      if (limited) return limited;

      const tenant = requireTenant(ctx);
      const state = userState(ctx);
      let draft: SubmitStart;
      try {
        draft = await state.startSubmit();
      } catch (error) {
        logToolError(tenant, "submit_draft", error);
        return toolError("The draft couldn't be reached, so no order was saved. Call submit_draft again in a moment.");
      }
      if (!draft.ok) return toolError(NOT_READY[draft.reason]);

      const { id, customer, items, orderDate } = draft;
      let result: CreateOrderResult;
      try {
        const newOrder = { customer, items, orderDate: orderDate ?? new Date().toISOString().slice(0, 10) };
        result = await forTenant(ctx, (c, orgId) => createOrder(c, orgId, newOrder, id), { write: true });
      } catch (error) {
        // The order may be saved or not, so the draft stays as it is, marked.
        return databaseError(
          tenant,
          "submit_draft",
          error,
          "The order may or may not be saved. Call submit_draft again: it finds the order if it was saved, and never saves it twice. The draft is kept until then.",
        );
      }

      // The transaction is over, so the end is certain. Only now may the draft go.
      let draftReleased = true;
      try {
        await state.endSubmit(id, result.ok ? "saved" : "not saved");
      } catch (error) {
        logToolError(tenant, "submit_draft", error);
        draftReleased = false;
      }
      if (!result.ok) {
        return toolError(`${explainRefusal(result, customer)} Nothing was saved, and the draft is kept. Correct it with add_to_draft, then submit again.`);
      }
      const { order: saved, alreadySaved } = result;
      const text = [
        alreadySaved
          ? `This draft was already saved as order ${saved.orderId}, so no second order was made. It is for ${saved.customer}, dated ${saved.orderDate}. Total ${saved.total.toFixed(2)}.`
          : `Order ${saved.orderId} saved for ${saved.customer}, dated ${saved.orderDate}. Total ${saved.total.toFixed(2)}.`,
        markdownTable(saved.lines, MAX_ORDER_ITEMS),
        draftReleased ? "The draft is cleared." : "The draft couldn't be cleared. Call submit_draft once more to clear it: it won't save the order again.",
      ].join("\n\n");
      return { content: [{ type: "text", text }], structuredContent: { ...saved, alreadySaved } };
    },
  );
}

const NOT_READY: Record<Extract<SubmitStart, { ok: false }>["reason"], string> = {
  "no draft": "There is no draft to submit. If one was submitted before, look for its order in list_orders first. A draft is deleted after 24 hours without a change. Start a new one with add_to_draft.",
  "no customer": "The draft has no customer yet, so nothing was saved. Ask the user who it is for, and add it with add_to_draft.",
  "no products": "The draft has no products yet, so nothing was saved. Ask the user what to order, and add it with add_to_draft.",
};

function showDraft(draft: Draft | null) {
  if (!draft) {
    return { content: [{ type: "text" as const, text: "There is no draft order. Start one with add_to_draft." }], structuredContent: { draft: null } };
  }
  const { customer, orderDate, items, submitting } = draft;
  const text = [
    `Draft order, not saved yet. Customer: ${customer ?? "not given yet"}. Date: ${orderDate ?? "the day it is submitted"}.`,
    items.length > 0 ? markdownTable(items, MAX_ORDER_ITEMS) : "No products yet.",
    submitting ? FINISH_FIRST : "Prices are set from the catalog when it is submitted.",
  ].join("\n\n");
  return { content: [{ type: "text" as const, text }], structuredContent: { draft: { customer, orderDate, items, submitNotConfirmed: submitting } } };
}
