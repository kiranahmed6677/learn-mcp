import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { asOwner, callTool, createTestUser, type ToolResult } from "./helpers";

// A company of its own, so new orders don't change the totals other tests check.
const ORG = `org_draft_${crypto.randomUUID().slice(0, 8)}`;

beforeAll(async () => {
  await asOwner(async (c) => {
    await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 1, 'Food')", [ORG]);
    await c.query("INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) VALUES ($1, 1, 1, 'Rice 10kg', 19.99), ($1, 2, 1, 'Tea', 3)", [ORG]);
    await c.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'One Mart', 'one@mart.example', 'Multan')", [ORG]);
  });
});

afterEach(() => vi.restoreAllMocks());

/** Each test gets a new user, and so an empty draft. A plain member: drafts aren't only for admins. */
const newRep = async () => (await createTestUser("member", ORG)).token;
const rice = (quantity: number) => ({ product: "Rice 10kg", quantity });

async function ok(call: Promise<ToolResult>): Promise<ToolResult> {
  const result = await call;
  expect(result.isError, result.content[0]?.text).toBeFalsy();
  return result;
}
async function refused(call: Promise<ToolResult>): Promise<string> {
  const result = await call;
  expect(result.isError, result.content[0]?.text).toBe(true);
  return result.content[0]!.text;
}
const draftOf = async (token: string) => (await ok(callTool(token, "view_draft"))).structuredContent.draft;
const orderIds = async () =>
  (await asOwner((c) => c.query<{ id: string }>("SELECT order_id AS id FROM sales.orders WHERE org_id = $1 ORDER BY 1", [ORG]))).rows.map((r) => r.id);

/** Makes the next statement of this kind fail for the Worker. "after" runs it first: Postgres did it, but the answer is lost. */
function breakConnection(statement: string, when: "before" | "after"): void {
  const query = Client.prototype.query as (...args: unknown[]) => Promise<unknown>;
  let done = false;
  vi.spyOn(Client.prototype, "query").mockImplementation(async function (this: Client, ...args: unknown[]) {
    if (done || args[0] !== statement) return query.apply(this, args);
    done = true;
    if (when === "after") await query.apply(this, args);
    throw new Error("connection lost");
  } as never);
}

describe("building a draft over several calls", () => {
  it("keeps what was said before, and saves nothing in Neon", async () => {
    const token = await newRep();
    const before = await orderIds();
    expect(await draftOf(token)).toBeNull();
    await ok(callTool(token, "add_to_draft", { customer: "One Mart" }));
    await ok(callTool(token, "add_to_draft", { items: [rice(3), { product: "Tea", quantity: 1 }] }));
    await ok(callTool(token, "add_to_draft", { items: [rice(5)], orderDate: "2026-12-01" }));
    expect(await draftOf(token)).toEqual({
      customer: "One Mart",
      orderDate: "2026-12-01",
      items: [rice(5), { product: "Tea", quantity: 1 }],
      submitNotConfirmed: false,
    });
    expect(await orderIds()).toEqual(before);
  });

  it("takes a product out with quantity 0", async () => {
    const token = await newRep();
    await ok(callTool(token, "add_to_draft", { items: [rice(3), { product: "Tea", quantity: 1 }] }));
    await ok(callTool(token, "add_to_draft", { items: [{ product: "TEA", quantity: 0 }] }));
    expect((await draftOf(token)).items).toEqual([rice(3)]);
  });

  it("refuses a 51st product and keeps the draft", async () => {
    const token = await newRep();
    await ok(callTool(token, "add_to_draft", { items: Array.from({ length: 50 }, (_, i) => ({ product: `P${i}`, quantity: 1 })) }));
    expect(await refused(callTool(token, "add_to_draft", { items: [rice(1)] }))).toContain("at most 50 products");
    expect((await draftOf(token)).items).toHaveLength(50);
  });

  it.each([
    ["nothing at all", {}],
    ["a negative quantity", { items: [rice(-1)] }],
    ["the same product twice", { items: [rice(1), { product: "rice 10KG", quantity: 2 }] }],
    ["a price", { items: [{ ...rice(1), price: 1 }] }],
    ["a user ID", { customer: "One Mart", userId: "somebody" }],
    ["a date in the future", { orderDate: "2999-01-01" }],
  ])("refuses %s", async (_, args) => {
    const token = await newRep();
    await refused(callTool(token, "add_to_draft", args));
    expect(await draftOf(token)).toBeNull();
  });

  it("clears the draft, and says when there was none", async () => {
    const token = await newRep();
    await ok(callTool(token, "add_to_draft", { items: [rice(1)] }));
    expect((await ok(callTool(token, "clear_draft"))).structuredContent).toEqual({ cleared: true });
    expect(await draftOf(token)).toBeNull();
    expect((await ok(callTool(token, "clear_draft"))).structuredContent).toEqual({ cleared: false });
  });
});

describe("submit_draft", () => {
  it("saves the order at catalog prices, then clears the draft", async () => {
    const token = await newRep();
    await ok(callTool(token, "add_to_draft", { customer: "one@mart.example", items: [rice(3), { product: "tea", quantity: 2 }], orderDate: "2026-12-01" }));
    const { structuredContent } = await ok(callTool(token, "submit_draft"));
    expect(structuredContent).toMatchObject({
      orderDate: "2026-12-01",
      customer: "One Mart",
      lines: [{ ...rice(3), unitPrice: 19.99 }, { product: "Tea", quantity: 2, unitPrice: 3 }],
      total: 65.97,
      alreadySaved: false,
    });
    expect(await orderIds()).toContain(structuredContent.orderId);
    expect(await draftOf(token)).toBeNull();
  });

  it("uses today when the draft has no date", async () => {
    const token = await newRep();
    await ok(callTool(token, "add_to_draft", { customer: "One Mart", items: [rice(1)] }));
    expect((await ok(callTool(token, "submit_draft"))).structuredContent.orderDate).toBe(new Date().toISOString().slice(0, 10));
  });

  it("says what is missing, saves nothing and keeps the draft open", async () => {
    const token = await newRep();
    const before = await orderIds();
    expect(await refused(callTool(token, "submit_draft"))).toContain("no draft to submit");
    await ok(callTool(token, "add_to_draft", { items: [rice(1)] }));
    expect(await refused(callTool(token, "submit_draft"))).toContain("no customer yet");
    await ok(callTool(token, "add_to_draft", { customer: "One Mart", items: [rice(0)] }));
    expect(await refused(callTool(token, "submit_draft"))).toContain("no products yet");
    expect(await orderIds()).toEqual(before);
    await ok(callTool(token, "add_to_draft", { items: [rice(1)] }));
  });

  it("keeps a draft that Neon refuses, so it can be corrected and submitted", async () => {
    const token = await newRep();
    const before = await orderIds();
    await ok(callTool(token, "add_to_draft", { customer: "Nobody", items: [rice(1), { product: "Gold", quantity: 1 }] }));
    expect(await refused(callTool(token, "submit_draft"))).toContain('no customer "Nobody"');
    await ok(callTool(token, "add_to_draft", { customer: "One Mart" }));
    expect(await refused(callTool(token, "submit_draft"))).toContain('"Gold"');
    expect(await orderIds()).toEqual(before);
    await ok(callTool(token, "add_to_draft", { items: [{ product: "Gold", quantity: 0 }] }));
    await ok(callTool(token, "submit_draft"));
    expect(await orderIds()).toHaveLength(before.length + 1);
  });

  it("makes one order when the same draft is submitted five times at once", async () => {
    const token = await newRep();
    const before = await orderIds();
    await ok(callTool(token, "add_to_draft", { customer: "One Mart", items: [rice(1)] }));
    const results = await Promise.all(Array.from({ length: 5 }, () => callTool(token, "submit_draft")));
    expect(await orderIds()).toHaveLength(before.length + 1);
    // A call that comes after the draft is cleared finds none. The others all name the same order.
    const saved = results.filter((r) => !r.isError);
    expect(new Set(saved.map((r) => r.structuredContent.orderId)).size).toBe(1);
    expect(saved.filter((r) => !r.structuredContent.alreadySaved)).toHaveLength(1);
    for (const r of results.filter((r) => r.isError)) expect(r.content[0]!.text).toContain("no draft to submit");
    expect(await draftOf(token)).toBeNull();
  });

  it("finds the order again when it was saved but the answer was lost", async () => {
    const token = await newRep();
    const before = await orderIds();
    await ok(callTool(token, "add_to_draft", { customer: "One Mart", items: [rice(2)] }));
    breakConnection("COMMIT", "after");
    expect(await refused(callTool(token, "submit_draft"))).toContain("Call submit_draft again");
    const after = await orderIds();
    expect(after).toHaveLength(before.length + 1); // it really was saved

    // Until we know, the draft can't change: the change would be lost.
    expect(await draftOf(token)).toMatchObject({ items: [rice(2)], submitNotConfirmed: true });
    expect(await refused(callTool(token, "add_to_draft", { items: [rice(9)] }))).toContain("submit_draft again first");
    expect(await refused(callTool(token, "clear_draft"))).toContain("submit_draft again first");

    // A price change in between doesn't touch the order that was saved.
    await asOwner((c) => c.query("UPDATE sales.products SET list_price = 50 WHERE org_id = $1 AND product_id = 1", [ORG]));
    const again = await ok(callTool(token, "submit_draft"));
    await asOwner((c) => c.query("UPDATE sales.products SET list_price = 19.99 WHERE org_id = $1 AND product_id = 1", [ORG]));
    expect(again.structuredContent).toMatchObject({ customer: "One Mart", lines: [{ ...rice(2), unitPrice: 19.99 }], total: 39.98, alreadySaved: true });
    expect(after).toContain(again.structuredContent.orderId);
    expect(again.content[0]!.text).toContain("no second order was made");
    expect(await orderIds()).toEqual(after);
    expect(await draftOf(token)).toBeNull();
  });

  it("saves the order on the second try when the first never reached Neon", async () => {
    const token = await newRep();
    const before = await orderIds();
    await ok(callTool(token, "add_to_draft", { customer: "One Mart", items: [rice(1)] }));
    breakConnection("BEGIN", "before");
    await refused(callTool(token, "submit_draft"));
    expect(await orderIds()).toEqual(before);
    expect((await ok(callTool(token, "submit_draft"))).structuredContent.alreadySaved).toBe(false);
    expect(await orderIds()).toHaveLength(before.length + 1);
  });
});
