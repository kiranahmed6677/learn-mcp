import type { CallToolResult } from "@modelcontextprotocol/client";
import { ORDER_REFUSED, type CreatedOrder, type OrderFormData, type OrdersPage, type SalesSummary } from "../../src/ui/shapes";
import orderForm from "../../dist/widgets/order-form.html?raw";
import ordersTable from "../../dist/widgets/orders-table.html?raw";
import salesChart from "../../dist/widgets/sales-chart.html?raw";

// Made-up results, in the shape the real tools return. No real company's data.

export interface Example {
  page: string;
  input: Record<string, unknown>;
  /** Null: the result never comes, to see the waiting view. */
  result: CallToolResult | null;
  /** What the pretend server answers when the widget calls a tool. */
  onCall?: (args: Record<string, unknown>) => CallToolResult;
  /** False: a chat app that doesn't let widgets call tools. */
  canCallTools?: boolean;
}

const ORDERS = Array.from({ length: 45 }, (_, i) => ({
  orderId: `SO-${1320 - i}`,
  orderDate: new Date(Date.UTC(2026, 11, 28 - i)).toISOString().slice(0, 10),
  customer: ["Karakoram Store", "Bilal Traders", "Sea View Mart and Wholesale Company of Karachi"][i % 3]!,
  lines: (i % 4) + 1,
  total: 1250.5 + i * 310,
}));

const answer = (structuredContent: OrdersPage | SalesSummary | OrderFormData | CreatedOrder): CallToolResult => ({ content: [{ type: "text", text: "Done." }], structuredContent });
const failure: CallToolResult = { isError: true, content: [{ type: "text", text: "The sales database didn't complete the request." }] };

/** Pages of 20. Here the cursor is simply where the next page starts. */
function ordersFrom(start: number, currency: string | null = "PKR"): CallToolResult {
  const next = start + 20;
  return answer({ orders: ORDERS.slice(start, next), matchingOrders: ORDERS.length, nextCursor: next < ORDERS.length ? String(next) : null, currency });
}

const summary = (groupBy: SalesSummary["groupBy"], rows: SalesSummary["rows"], more: Partial<SalesSummary> = {}): CallToolResult => {
  const revenue = rows.reduce((sum, row) => sum + Number(row.revenue), 0);
  const orders = 214;
  return answer({ groupBy, period: { from: null, to: null }, totals: { orders, revenue, averageOrderValue: revenue / orders }, rows, moreRows: false, currency: "PKR", ...more });
};
// June 2026 has no sales, so the tool returns no row for it.
const MONTHS = [310, 285.5, 402, 377, 520, 0, 451, 498, 610, 584, 902.25, 733].flatMap((thousands, i) =>
  thousands ? [{ month: `2026-${String(i + 1).padStart(2, "0")}`, orders: 12 + i, revenue: thousands * 1000 }] : [],
);
const PRODUCTS = ["Basmati Rice 10kg", "Thermal Label Printer with USB and Bluetooth", "Green Tea", "Cooking Oil 5L", "Matches"].map((product, i) => ({
  product,
  category: ["Food", "Hardware", "Drinks", "Food", "Home"][i]!,
  units: 400 - i * 60,
  revenue: [1_250_000, 940_500, 310_250, 88_000, 950.5][i]!,
}));

const FORM: OrderFormData = {
  products: [{ name: "Basmati Rice 10kg", price: 3200 }, { name: "Green Tea", price: 450.5 }, { name: "Matches", price: 0.1 }],
  moreProducts: false,
  customers: [{ name: "Bilal Traders", email: null }, { name: "Twin Store", email: "a@twin.example" }, { name: "Twin Store", email: "b@twin.example" }],
  moreCustomers: false,
  filledIn: { customer: "Bilal Traders", items: [{ product: "Green Tea", quantity: 3 }, { product: "Matches", quantity: 7 }], orderDate: null },
  currency: "PKR",
};
/** What create_order answers, at the prices above. */
const saved = (args: Record<string, unknown>): CallToolResult => {
  const lines = (args.items as { product: string; quantity: number }[]).map((item) => ({ ...item, unitPrice: FORM.products.find((p) => p.name === item.product)!.price }));
  const total = lines.reduce((sum, l) => sum + Math.round(l.unitPrice * 100) * l.quantity, 0) / 100;
  return answer({ orderId: "SO-1321", orderDate: String(args.orderDate), customer: String(args.customer), lines, total });
};
const refused: CallToolResult = { isError: true, content: [{ type: "text", text: "There is no such customer." }], _meta: { [ORDER_REFUSED]: { reason: "no customer" } } };
const wait: CallToolResult = { isError: true, content: [{ type: "text", text: "Too many changes." }], _meta: { [ORDER_REFUSED]: { reason: "wait", retryAfterSeconds: 42 } } };
const form = { page: orderForm, input: {}, result: answer(FORM) };

const base = { page: ordersTable, input: { limit: 20 }, result: ordersFrom(0) };

export const EXAMPLES: Record<string, Example> = {
  "Orders: three pages": { ...base, onCall: (args) => ordersFrom(Number(args.cursor)) },
  "Orders: next page fails": { ...base, onCall: () => failure },
  "Orders: no currency set": { ...base, result: ordersFrom(40, null) },
  "Orders: app without tool calls": { ...base, canCallTools: false },
  "Orders: nothing found": { ...base, result: answer({ orders: [], matchingOrders: 0, nextCursor: null, currency: "PKR" }) },
  "Orders: error": { ...base, result: failure },
  "Orders: still loading": { ...base, result: null },
  "Chart: 12 months": { page: salesChart, input: {}, result: summary("month", MONTHS) },
  "Chart: 24 months": { page: salesChart, input: {}, result: summary("month", [2025, 2026].flatMap((year) => MONTHS.map((m) => ({ ...m, month: m.month.replace("2026", String(year)) }))), { moreRows: true }) },
  "Chart: one month": { page: salesChart, input: {}, result: summary("month", MONTHS.slice(0, 1)) },
  "Chart: products": { page: salesChart, input: {}, result: summary("product", PRODUCTS, { moreRows: true }) },
  "Chart: customers, no currency": { page: salesChart, input: {}, result: summary("customer", ORDERS.slice(0, 3).map((o, i) => ({ customer: o.customer, city: "Karachi", orders: 9 - i, revenue: 5000 - i * 900 })), { currency: null }) },
  "Chart: no sales": { page: salesChart, input: {}, result: summary("month", []) },
  "Form: filled in": { ...form, onCall: saved },
  "Form: empty": { ...form, result: answer({ ...FORM, filledIn: { customer: null, items: [], orderDate: null } }), onCall: saved },
  "Form: server refuses": { ...form, onCall: () => refused },
  "Form: too many changes": { ...form, onCall: () => wait },
  "Form: unclear failure": { ...form, onCall: () => failure },
  "Form: app without tool calls": { ...form, canCallTools: false },
};
