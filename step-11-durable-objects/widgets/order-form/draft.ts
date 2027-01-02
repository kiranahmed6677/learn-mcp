import type { CallToolResult } from "@modelcontextprotocol/client";
import { createdOrderSchema, newOrderSchema, ORDER_REFUSED, orderRefusedSchema, type CreatedOrder, type NewOrderInput, type OrderFormData } from "../../src/ui/shapes";

// The order while the user is still writing it, and what create_order's answers mean.

export interface Draft {
  customer: string;
  /** The quantity is text, because that is what an input holds while somebody types. */
  items: { product: string; quantity: string }[];
  orderDate: string;
}

export function startDraft({ filledIn }: OrderFormData, today: string): Draft {
  const items = filledIn.items.map((item) => ({ product: item.product, quantity: String(item.quantity) }));
  return { customer: filledIn.customer ?? "", items: items.length > 0 ? items : [{ product: "", quantity: "1" }], orderDate: filledIn.orderDate ?? today };
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Today's price, or null for a product that isn't in the list. */
export const priceOf = (data: OrderFormData, product: string): number | null => data.products.find((p) => same(p.name, product))?.price ?? null;

/** What the order would cost now, or null when a price isn't known. In whole cents, because 0.1 + 0.2 isn't exactly 0.3. */
export function estimate(data: OrderFormData, items: NewOrderInput["items"]): number | null {
  let cents = 0;
  for (const { product, quantity } of items) {
    const price = priceOf(data, product);
    if (price === null) return null;
    cents += Math.round(price * 100) * quantity;
  }
  return cents / 100;
}

/** A field's name, such as "customer" or "items.0.product", and what is wrong with it. */
export type Problems = Record<string, string>;

/**
 * Checks a draft with create_order's own rules, and against the lists. This only
 * saves the user a trip: the server checks everything again, and it alone decides.
 */
export function checkDraft(draft: Draft, data: OrderFormData): { order: NewOrderInput } | { problems: Problems } {
  const problems: Problems = {};
  const parsed = newOrderSchema.safeParse({
    customer: draft.customer,
    items: draft.items.map(({ product, quantity }) => ({ product, quantity: Number(quantity) })),
    orderDate: draft.orderDate,
  });
  for (const issue of parsed.error?.issues ?? []) problems[issue.path.join(".")] ??= sentence(issue.message);

  const named = data.customers.filter((c) => same(c.name, draft.customer));
  if (named.length > 0 && named.every((c) => c.email !== null)) {
    problems.customer ??= `Several customers have this name. Use the email: ${named.map((c) => c.email).join(" or ")}.`;
  } else if (named.length === 0 && !data.moreCustomers && !draft.customer.includes("@")) {
    problems.customer ??= "This customer isn't in your list.";
  }
  draft.items.forEach(({ product }, i) => {
    if (!data.moreProducts && priceOf(data, product) === null) problems[`items.${i}.product`] ??= "This product isn't in your catalog.";
  });
  return parsed.success && Object.keys(problems).length === 0 ? { order: parsed.data } : { problems };
}

const sentence = (text: string) => `${text[0]!.toUpperCase()}${text.slice(1)}.`;

export type Outcome =
  | { kind: "saved"; order: CreatedOrder }
  /** The server said no, so nothing was saved. */
  | { kind: "refused"; problems: Problems }
  /** Too many changes at once. Nothing was saved, and the same order can be sent again later. */
  | { kind: "wait"; seconds: number }
  /** It may or may not be saved. Trying again could make a second order. */
  | { kind: "unknown" };

export function readOutcome(result: CallToolResult, order: NewOrderInput): Outcome {
  if (!result.isError) {
    const saved = createdOrderSchema.safeParse(result.structuredContent);
    return saved.success ? { kind: "saved", order: saved.data } : { kind: "unknown" };
  }
  const refused = orderRefusedSchema.safeParse(result._meta?.[ORDER_REFUSED]);
  if (!refused.success) return { kind: "unknown" };
  const { reason, missing = [], retryAfterSeconds = 60 } = refused.data;
  if (reason === "wait") return { kind: "wait", seconds: retryAfterSeconds };
  if (reason === "no customer") return { kind: "refused", problems: { customer: "There is no such customer. Use the exact full name or email." } };
  if (reason === "several customers") return { kind: "refused", problems: { customer: "Several customers have this name. Use the customer's email." } };
  const problems: Problems = {};
  order.items.forEach(({ product }, i) => {
    if (missing.some((name) => same(name, product))) problems[`items.${i}.product`] = "This product isn't in your catalog.";
  });
  return { kind: "refused", problems };
}
