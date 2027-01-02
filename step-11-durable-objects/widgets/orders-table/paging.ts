import type { OrdersPage } from "../../src/ui/shapes";

const FILTERS = ["from", "to", "customer", "product", "limit"] as const;

/** What to pass to list_orders for the next page: the same filters, and the place to go on from. */
export function nextArguments(input: Record<string, unknown> | null, cursor: string): Record<string, unknown> {
  const kept = FILTERS.filter((key) => input?.[key] !== undefined).map((key) => [key, input![key]]);
  return { ...Object.fromEntries(kept), cursor };
}

/**
 * "Orders 21 to 40 of 312". When the model itself asked for a later page, we don't
 * know how many came before it, so then only "20 of 312 orders".
 */
export function rangeLabel(pages: OrdersPage[], index: number, startsAtFirst: boolean): string {
  const { orders, matchingOrders } = pages[index]!;
  if (!startsAtFirst) return `${orders.length} of ${matchingOrders} orders`;
  const before = pages.slice(0, index).reduce((sum, page) => sum + page.orders.length, 0);
  return `Orders ${before + 1} to ${before + orders.length} of ${matchingOrders}`;
}
