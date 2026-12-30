import { z } from "zod";

// The results that a tool returns and its widget reads: one schema for both, so
// they can't drift apart. Only zod may be imported here, because this file also
// goes into the widgets, which run in the browser.

const currency = z.string().nullable().describe("The company's currency code, such as PKR. Null when it isn't known: say so and don't guess.");

export const orderSchema = z.object({
  orderId: z.string(),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.number().int().describe("How many products the order has."),
  total: z.number().describe("The whole order's value at the prices paid, in the company's currency."),
});
export type Order = z.infer<typeof orderSchema>;

/** What list_orders returns. */
export const ordersPageSchema = z.object({
  orders: z.array(orderSchema).describe("One page of orders, newest first."),
  matchingOrders: z.number().int().describe("How many orders match the filters, over all pages."),
  nextCursor: z.string().nullable().describe("Pass this as cursor to get the next page. Null on the last page."),
  currency,
});
export type OrdersPage = z.infer<typeof ordersPageSchema>;

const cell = z.union([z.string(), z.number(), z.null()]);

/** What get_sales_summary returns. */
export const salesSummarySchema = z.object({
  groupBy: z.enum(["month", "product", "customer"]),
  period: z.object({ from: z.string().nullable(), to: z.string().nullable() }),
  totals: z
    .object({ orders: z.number().int(), revenue: z.number(), averageOrderValue: z.number() })
    .describe("The whole period, including rows left out below. Money is in the company's currency."),
  rows: z.array(z.record(z.string(), cell)).describe("One object per month, product or customer."),
  moreRows: z.boolean().describe("True when the breakdown was cut off at the limit."),
  currency,
});
export type SalesSummary = z.infer<typeof salesSummarySchema>;
