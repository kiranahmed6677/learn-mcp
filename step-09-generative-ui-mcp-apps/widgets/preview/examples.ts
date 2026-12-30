import type { CallToolResult } from "@modelcontextprotocol/client";
import ordersTable from "../../dist/widgets/orders-table.html?raw";

// Made-up results, in the shape the real tools return. No real company's data.

export interface Example {
  page: string;
  input: Record<string, unknown>;
  /** Null: the result never comes, to see the waiting view. */
  result: CallToolResult | null;
}

const orders = Array.from({ length: 20 }, (_, i) => ({
  orderId: `SO-${1320 - i}`,
  orderDate: `2026-12-${String(28 - i).padStart(2, "0")}`,
  customer: ["Karakoram Store", "Bilal Traders", "Sea View Mart"][i % 3]!,
  lines: (i % 4) + 1,
  total: 1250.5 + i * 310,
}));

export const EXAMPLES: Record<string, Example> = {
  "Orders: first page": {
    page: ordersTable,
    input: { limit: 20 },
    result: { content: [{ type: "text", text: "20 of 312 matching order(s)." }], structuredContent: { orders, matchingOrders: 312, nextCursor: "next" } },
  },
  "Orders: still loading": { page: ordersTable, input: { limit: 20 }, result: null },
};
