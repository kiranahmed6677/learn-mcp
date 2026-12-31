import { beforeAll, describe, expect, it } from "vitest";
import { ORDER_REFUSED, orderFormSchema, orderRefusedSchema } from "../src/ui/shapes";
import { checkDraft, readOutcome, startDraft } from "../widgets/order-form/draft";
import { asOwner, callTool, createTestUser, type TestUser } from "./helpers";
import { addCompany } from "./two-companies";

// The order form's own path: open it, then save with the call its button makes.
// That it shows nothing of another company is also attacked in test/tenancy/.

let user: TestUser;
beforeAll(async () => {
  user = await createTestUser("member", `org_form_${crypto.randomUUID().slice(0, 8)}`);
  await addCompany(user.orgId, "ours");
});

const open = async (token: string, args: Record<string, unknown> = {}) => {
  const result = await callTool(token, "show_order_form", args);
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return orderFormSchema.strict().parse(result.structuredContent);
};
const orders = async () =>
  (await asOwner((c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM sales.orders WHERE org_id = $1", [user.orgId]))).rows[0]!.n;

describe("show_order_form", () => {
  it("offers the company's products and customers, without emails, and saves nothing", async () => {
    const before = await orders();
    expect(await open(user.token, { customer: "North Mart", items: [{ product: "Tea" }] })).toEqual({
      products: [{ name: "Tea", price: 3 }, { name: "Rice", price: 20 }],
      moreProducts: false,
      customers: [{ name: "North Mart", email: null }, { name: "South Mart", email: null }],
      moreCustomers: false,
      filledIn: { customer: "North Mart", items: [{ product: "Tea", quantity: 1 }], orderDate: null },
      currency: "PKR",
    });
    expect(await orders()).toBe(before);
  });

  it("saves one order with the call the Save button makes, at the catalog's price", async () => {
    const data = await open(user.token, { customer: "south@mart.example", items: [{ product: "Rice", quantity: 2 }] });
    const checked = checkDraft(startDraft(data, "2026-12-01"), data);
    if ("problems" in checked) throw new Error(JSON.stringify(checked.problems));
    const before = await orders();
    const outcome = readOutcome((await callTool(user.token, "create_order", { ...checked.order })) as never, checked.order);
    expect(outcome).toMatchObject({ kind: "saved", order: { customer: "South Mart", total: 40 } });
    expect(await orders()).toBe(before + 1);
  });

  it("gets the reason for a refusal in a form it can read, and refuses an added company", async () => {
    const line = { product: "Tea", quantity: 1 };
    const why = async (args: Record<string, unknown>) => {
      const result = (await callTool(user.token, "create_order", args)) as { isError?: boolean; _meta?: Record<string, unknown> };
      expect(result.isError).toBe(true);
      return orderRefusedSchema.safeParse(result._meta?.[ORDER_REFUSED]).data;
    };
    expect(await why({ customer: "Nobody", items: [line] })).toEqual({ reason: "no customer" });
    expect(await why({ customer: "North Mart", items: [line, { product: "Gold", quantity: 1 }] })).toEqual({ reason: "no products", missing: ["Gold"] });
    expect(await why({ customer: "North Mart", items: [line], org_id: user.orgId })).toBeUndefined();
  });

  it("gives emails only for a shared name, and at most 100 of each, with the named ones among them", async () => {
    const big = await createTestUser("member", `org_form_big_${crypto.randomUUID().slice(0, 8)}`);
    await asOwner(async (c) => {
      await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 1, 'Food')", [big.orgId]);
      await c.query("INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) SELECT $1, n, 1, 'P' || lpad(n::text, 3, '0'), n FROM generate_series(1, 120) n", [big.orgId]);
      await c.query(
        "INSERT INTO sales.customers (org_id, customer_id, name, email, city) SELECT $1, n, CASE WHEN n <= 2 THEN 'A Twin' ELSE 'C' || lpad(n::text, 3, '0') END, 'c' || n || '@mart.example', 'Multan' FROM generate_series(1, 120) n",
        [big.orgId],
      );
    });
    const data = await open(big.token, { customer: "c119", items: [{ product: "p120", quantity: 1 }] });
    expect([data.products.length, data.moreProducts, data.customers.length, data.moreCustomers]).toEqual([100, true, 100, true]);
    expect(data.products[0]).toEqual({ name: "P120", price: 120 });
    expect(data.customers[0]).toEqual({ name: "C119", email: null });
    expect(data.customers.filter((x) => x.email)).toEqual([{ name: "A Twin", email: "c1@mart.example" }, { name: "A Twin", email: "c2@mart.example" }]);
  });
});
