import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import orderForm from "../../dist/widgets/order-form.html";
import ordersTable from "../../dist/widgets/orders-table.html";
import salesChart from "../../dist/widgets/sales-chart.html";

// The widgets' pages. Each is the same for every company and holds no data: a
// widget gets its data only from the results of tools, which check the company.
//
// The v1 in an address matters: chat apps keep old copies of a page. After
// changing a page that is already live, raise its version so they fetch the new one.

export const WIDGETS = {
  ordersTable: { uri: "ui://stockroom/orders-table/v1.html", title: "Orders table", description: "Single orders in a table with Next and Back, from list_orders.", html: ordersTable },
  salesChart: { uri: "ui://stockroom/sales-chart/v1.html", title: "Sales chart", description: "Sales by month, product or customer, from get_sales_summary.", html: salesChart },
  orderForm: { uri: "ui://stockroom/order-form/v1.html", title: "Order form", description: "Enter, check and save one new order, opened by show_order_form.", html: orderForm },
} as const;

export function registerWidgets(server: McpServer): void {
  for (const { uri, title, description, html } of Object.values(WIDGETS)) {
    // No _meta.ui.csp: a widget may load nothing from outside, which is the default.
    registerAppResource(server, title, uri, { title, description }, () => ({
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html }],
    }));
  }
}
