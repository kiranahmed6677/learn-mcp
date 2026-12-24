import { beforeAll, describe, expect, it } from "vitest";
import { asEnterpriseOwner, asOwner, callTool, createTestUser, makeEnterprise, type TestUser } from "./helpers";
import { addCompany, runAll, TOOL_CASES } from "./two-companies";

// The tenant router, from outside: one shared company and one enterprise
// company call the same tools, over two real databases.
//
// The enterprise company also has rows in the shared database under its own id,
// marked LEAK. Row-level security would show those to it, so only the router
// keeps them out of its answers. The shared company has the same trap set in
// the enterprise database.

let enterprise: TestUser;
let shared: TestUser;

beforeAll(async () => {
  enterprise = await createTestUser("admin", `org_ent_${crypto.randomUUID().slice(0, 8)}`);
  shared = await createTestUser("admin", `org_shared_${crypto.randomUUID().slice(0, 8)}`);
  await makeEnterprise(enterprise.orgId);
  await addCompany(enterprise.orgId, "ours", asEnterpriseOwner);
  await addCompany(enterprise.orgId, "theirs", asOwner);
  await addCompany(shared.orgId, "ours", asOwner);
  await addCompany(shared.orgId, "theirs", asEnterpriseOwner);
}, 90_000);

const orderCount = (inDatabase: typeof asOwner, orgId: string) =>
  inDatabase(async (c) => (await c.query<{ n: number }>("SELECT count(*)::int AS n FROM sales.orders WHERE org_id = $1", [orgId])).rows[0]!.n);

describe("tenant router", () => {
  it("really tests with two different databases", async () => {
    const name = (inDatabase: typeof asOwner) => inDatabase(async (c) => (await c.query("SELECT current_database() AS db")).rows[0].db);
    expect(await name(asOwner)).toMatch(/^step07_test_/);
    expect(await name(asEnterpriseOwner)).toMatch(/^step07_enterprise_test_/);
  });

  it.each(["enterprise", "shared"])("every tool of the %s company reads only its own database", async (which) => {
    const answers = await runAll((which === "enterprise" ? enterprise : shared).token);
    expect(new Set(answers.map((a) => a.tool)).size).toBe(Object.values(TOOL_CASES).filter((c) => c.length > 0).length); // all but the ones that write
    for (const { tool, args, found, output } of answers) {
      expect(found, `${tool} ${JSON.stringify(args)}`).toBeGreaterThan(0);
      expect(JSON.stringify(output), `${tool} ${JSON.stringify(args)}`).not.toContain("LEAK");
    }
  }, 60_000);

  it.each([
    ["enterprise", asEnterpriseOwner, asOwner],
    ["shared", asOwner, asEnterpriseOwner],
  ] as const)("create_order of the %s company saves in its own database only", async (which, own, other) => {
    const { orgId, token } = which === "enterprise" ? enterprise : shared;
    const before = [await orderCount(own, orgId), await orderCount(other, orgId)] as const;
    const result = await callTool(token, "create_order", { customer: "North Mart", items: [{ product: "Tea", quantity: 2 }] });
    // Its own price is 3. In the other database tea costs 7000.
    expect(result.structuredContent, result.content[0]!.text).toMatchObject({ orderId: "SO-1003", total: 6 });
    expect([await orderCount(own, orgId), await orderCount(other, orgId)]).toEqual([before[0] + 1, before[1]]);
  });

  it("saves the enterprise company's settings in its own database only", async () => {
    const thresholds = (inDatabase: typeof asOwner) =>
      inDatabase(async (c) => (await c.query("SELECT sales_threshold::float8 AS t FROM sales.company_settings WHERE org_id = $1", [enterprise.orgId])).rows);
    const result = await callTool(enterprise.token, "update_company_settings", { salesThreshold: 555 });
    expect(result.structuredContent).toMatchObject({ currency: "PKR", salesThreshold: 555 });
    expect(await thresholds(asEnterpriseOwner)).toEqual([{ t: 555 }]);
    expect(await thresholds(asOwner)).toEqual([{ t: 9000 }]);
  });

  it("the dedicated database still keeps other companies out", async () => {
    // Its migrations and row-level security are the same, so the demo company's
    // rows and the trap above stay hidden from the enterprise company.
    const result = await callTool(enterprise.token, "list_orders", { limit: 50 });
    expect(result.structuredContent.orders.map((o: { customer: string }) => o.customer).sort()).toEqual(
      expect.arrayContaining(["North Mart", "South Mart"]),
    );
    expect(result.structuredContent.matchingOrders).toBe(await orderCount(asEnterpriseOwner, enterprise.orgId));
  });

  it("mixed calls at the same time never cross over", async () => {
    const ask = async (user: TestUser) =>
      JSON.stringify((await callTool(user.token, "get_sales_summary", { groupBy: "customer" })).structuredContent);
    // Make the two answers different, so a mix-up shows.
    await callTool(enterprise.token, "create_order", { customer: "South Mart", items: [{ product: "Rice", quantity: 5 }] });
    const expected = { enterprise: await ask(enterprise), shared: await ask(shared) };
    expect(expected.enterprise).not.toBe(expected.shared);

    for (let round = 0; round < 5; round++) {
      const answers = await Promise.all(Array.from({ length: 10 }, (_, i) => ask(i % 2 ? enterprise : shared)));
      answers.forEach((answer, i) => expect(answer).toBe(i % 2 ? expected.enterprise : expected.shared));
    }
  }, 60_000);
});
