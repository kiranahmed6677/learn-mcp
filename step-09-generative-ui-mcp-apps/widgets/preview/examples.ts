import type { CallToolResult } from "@modelcontextprotocol/client";
import type { OrdersPage } from "../../src/ui/shapes";
import ordersTable from "../../dist/widgets/orders-table.html?raw";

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

const answer = (structuredContent: OrdersPage): CallToolResult => ({ content: [{ type: "text", text: "Orders." }], structuredContent });
const failure: CallToolResult = { isError: true, content: [{ type: "text", text: "The sales database didn't complete the request." }] };

/** Pages of 20. Here the cursor is simply where the next page starts. */
function ordersFrom(start: number, currency: string | null = "PKR"): CallToolResult {
  const next = start + 20;
  return answer({ orders: ORDERS.slice(start, next), matchingOrders: ORDERS.length, nextCursor: next < ORDERS.length ? String(next) : null, currency });
}

const base = { page: ordersTable, input: { limit: 20 }, result: ordersFrom(0) };

export const EXAMPLES: Record<string, Example> = {
  "Orders: three pages": { ...base, onCall: (args) => ordersFrom(Number(args.cursor)) },
  "Orders: next page fails": { ...base, onCall: () => failure },
  "Orders: no currency set": { ...base, result: ordersFrom(40, null) },
  "Orders: app without tool calls": { ...base, canCallTools: false },
  "Orders: nothing found": { ...base, result: answer({ orders: [], matchingOrders: 0, nextCursor: null, currency: "PKR" }) },
  "Orders: error": { ...base, result: failure },
  "Orders: still loading": { ...base, result: null },
};
