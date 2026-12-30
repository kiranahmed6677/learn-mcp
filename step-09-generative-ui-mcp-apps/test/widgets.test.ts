import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { WIDGETS } from "../src/ui/resources";
import { tenantKey } from "../src/tenant/names";
import { ordersPageSchema, salesSummarySchema } from "../src/ui/shapes";
import { nextArguments } from "../widgets/orders-table/paging";
import { callTool, createTestUser, listTools, MCP_URL, rpc } from "./helpers";
import { addCompany } from "./two-companies";

// The widgets' pages, as a chat app fetches them. That they hold nothing of
// another company is checked in test/tenancy/.

const pages = Object.values(WIDGETS);

describe("widget pages", () => {
  it.each(pages)("$uri is served as an MCP Apps page", async ({ uri }) => {
    const { token } = await createTestUser("member");
    const { contents } = (await rpc(token, "resources/read", { uri })).message.result as { contents: { uri: string; mimeType: string; text: string }[] };
    expect(contents).toHaveLength(1);
    expect(contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app" });
    expect(contents[0]!.text).toMatch(/^<!doctype html>/i);
    expect(contents[0]!.text).toContain('<div id="root">');
  });

  it("have a version in their address, because chat apps keep old copies", () => {
    for (const { uri } of pages) expect(uri).toMatch(/^ui:\/\/stockroom\/[a-z-]+\/v[0-9]+\.html$/);
  });

  it("aren't given to somebody without a token", async () => {
    const response = await exports.default.fetch(MCP_URL, {
      method: "POST",
      headers: { host: "localhost:8787", "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: pages[0]!.uri } }),
    });
    expect(response.status).toBe(401);
    expect(await response.text()).not.toContain("<!doctype");
  });

  it("aren't given to somebody who was removed from the company", async () => {
    const { token, userId } = await createTestUser("member");
    expect((await rpc(token, "resources/read", { uri: pages[0]!.uri })).status).toBe(200);
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(userId).run();
    expect((await rpc(token, "resources/read", { uri: pages[0]!.uri })).status).toBe(403);
  });
});

describe("tools with a widget", () => {
  let user: Awaited<ReturnType<typeof createTestUser>>;
  beforeAll(async () => {
    user = await createTestUser("member");
    await addCompany(user.orgId, "ours");
  });

  it("name their page, and only pages that exist", async () => {
    const linked = (await listTools(user.token)).filter((t) => t._meta?.ui?.resourceUri);
    expect(Object.fromEntries(linked.map((t) => [t.name, t._meta!.ui!.resourceUri]))).toEqual({
      get_sales_summary: WIDGETS.salesChart.uri,
      list_orders: WIDGETS.ordersTable.uri,
      show_order_form: WIDGETS.orderForm.uri,
    });
  });

  it("return exactly the shape the widget reads, and still a text answer", async () => {
    const orders = await callTool(user.token, "list_orders");
    expect(ordersPageSchema.strict().parse(orders.structuredContent)).toMatchObject({ matchingOrders: 2, currency: "PKR" });
    expect(orders.content[0]!.text).toContain("SO-1002");
    const summary = await callTool(user.token, "get_sales_summary", { groupBy: "month" });
    expect(salesSummarySchema.strict().parse(summary.structuredContent)).toMatchObject({ currency: "PKR" });
  });

  it("answer the widget's call for the next page, and refuse a company added to it", async () => {
    const input = { customer: "mart", limit: 1 };
    const first = ordersPageSchema.parse((await callTool(user.token, "list_orders", input)).structuredContent);
    const args = nextArguments(input, first.nextCursor!); // what the Next button sends
    const second = ordersPageSchema.parse((await callTool(user.token, "list_orders", args)).structuredContent);
    expect([...first.orders, ...second.orders].map((o) => o.orderId)).toEqual(["SO-1002", "SO-1001"]);
    expect((await callTool(user.token, "list_orders", { ...args, org_id: user.orgId })).isError).toBe(true);
  });

  it("refuse the Next button of somebody who was removed since the table appeared", async () => {
    const guest = await createTestUser("member", user.orgId);
    const first = await callTool(guest.token, "list_orders", { limit: 1 });
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(guest.userId).run();
    await expect(callTool(guest.token, "list_orders", { limit: 1, cursor: first.structuredContent.nextCursor })).rejects.toThrow(/HTTP 403/);
  });

  it("give no currency when the company hasn't set one, and never another company's", async () => {
    const { token, orgId } = await createTestUser("member");
    await env.TENANT_CACHE.put(tenantKey(user, "settings"), JSON.stringify({ currency: "EUR", fiscalYearStartMonth: null, salesThreshold: null }));
    expect((await callTool(token, "list_orders")).structuredContent).toEqual({ orders: [], matchingOrders: 0, nextCursor: null, currency: null });
    expect(orgId).not.toBe(user.orgId);
  });
});
