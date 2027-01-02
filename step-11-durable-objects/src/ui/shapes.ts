import { z } from "zod";
import { isoDate } from "../tools/inputs";

// The results that a tool returns and its widget reads: one schema for both, so
// they can't drift apart. Import only zod and files that use only zod, because this
// file also goes into the widgets, which run in the browser.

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

/** What show_order_form returns: the choices, and what the user has already said. */
export const orderFormSchema = z.object({
  products: z.array(z.object({ name: z.string(), price: z.number().describe("Today's catalog price.") })),
  moreProducts: z.boolean().describe("True when the catalog has more products than are listed."),
  customers: z.array(z.object({ name: z.string(), email: z.string().nullable().describe("Given only when several customers share the name.") })),
  moreCustomers: z.boolean().describe("True when the company has more customers than are listed."),
  filledIn: z.object({
    customer: z.string().nullable(),
    items: z.array(z.object({ product: z.string(), quantity: z.number().int() })),
    orderDate: z.string().nullable(),
  }),
  currency,
});
export type OrderFormData = z.infer<typeof orderFormSchema>;

const name = (what: string) =>
  z.string().trim().min(1, { error: `give the ${what}` }).max(200, { error: "use 200 characters or fewer" });

// "Today" depends on where the user is. The earliest time zone is 14 hours
// ahead of UTC, so a date is only in the future if it is in the future there too.
const latestToday = () => new Date(Date.now() + 14 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** The most products one order can have. */
export const MAX_ORDER_ITEMS = 50;

/** What create_order accepts. The order form checks with the same schema before it sends anything. */
export const newOrderSchema = z.strictObject({
  customer: name("customer's email or full name").describe(
    "The customer's email (best, because it is unique) or full name, as it is in the database. The customer must already exist.",
  ),
  items: z
    .array(
      z.strictObject({
        product: name("product's full name").describe("The product's full name, as it is in the catalog."),
        quantity: z
          .number()
          .int({ error: "use a whole number" })
          .min(1, { error: "use a quantity of at least 1" })
          .max(10_000, { error: "use a quantity of 10000 or less" }),
      }),
    )
    .min(1, { error: "an order needs at least one product" })
    .max(MAX_ORDER_ITEMS, { error: `an order can have at most ${MAX_ORDER_ITEMS} products` })
    .refine((items) => new Set(items.map((i) => i.product.toLowerCase())).size === items.length, {
      error: "the same product is listed twice: list it once and add the quantities together",
    })
    .describe("The products ordered, each one once. Prices come from the catalog, so there is no price to give."),
  orderDate: isoDate
    .refine((d) => d <= latestToday(), { error: "an order can't be dated in the future" })
    .optional()
    .describe("The day of the order (YYYY-MM-DD). Leave it out for today (UTC)."),
});
export type NewOrderInput = z.infer<typeof newOrderSchema>;

/** What create_order returns. */
export const createdOrderSchema = z.object({
  orderId: z.string().describe("The new order's number."),
  orderDate: z.string(),
  customer: z.string(),
  lines: z.array(z.object({ product: z.string(), quantity: z.number().int(), unitPrice: z.number() })),
  total: z.number().describe("The order's value, in the company's currency."),
});
export type CreatedOrder = z.infer<typeof createdOrderSchema>;

/**
 * Where create_order says, in a refusal's _meta, why it saved nothing. The form
 * needs to tell "certainly not saved" from "we don't know", and reading that out of
 * a sentence would break when the sentence changes.
 */
export const ORDER_REFUSED = "stockroom/order-refused";
export const orderRefusedSchema = z.object({
  reason: z.enum(["no customer", "several customers", "no products", "wait"]),
  missing: z.array(z.string()).optional().describe("The products that aren't in the catalog."),
  retryAfterSeconds: z.number().optional().describe("With wait: how long until the same call can work."),
});
