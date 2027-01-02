import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { asOwner, callTool, createTestUser, forgetWriteCalls, type TestUser } from "./helpers";

// A company of its own, so new orders don't change the totals other tests check.
const ORG = `org_create_${crypto.randomUUID().slice(0, 8)}`;
const OTHER = `org_create_other_${crypto.randomUUID().slice(0, 8)}`;

let token: string;
let rep: TestUser;
// One rep makes all these orders, more than the write limit allows in a minute.
afterEach(() => forgetWriteCalls(rep));
beforeAll(async () => {
  rep = await createTestUser("member", ORG);
  token = rep.token;
  await asOwner(async (c) => {
    for (const [org, prefix] of [[ORG, ""], [OTHER, "Hidden "]]) {
      await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 1, 'Food')", [org]);
      await c.query(
        "INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) VALUES ($1, 1, 1, $2, 19.99), ($1, 2, 1, $3, 0.10)",
        [org, `${prefix}Rice 10kg`, `${prefix}Matches`],
      );
      await c.query(
        `INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES
           ($1, 1, $2, 'one@mart.example', 'Multan'), ($1, 2, 'Twin Store', 'twin-a@mart.example', 'Sialkot'),
           ($1, 3, 'Twin Store', 'twin-b@mart.example', 'Sukkur')`,
        [org, `${prefix}One Mart`],
      );
    }
  });
});

const rice = { product: "Rice 10kg", quantity: 1 };

async function orderCount(): Promise<number> {
  const { rows } = await asOwner((c) => c.query<{ n: number }>("SELECT count(*)::int AS n FROM sales.orders WHERE org_id = $1", [ORG]));
  return rows[0]!.n;
}

/** Calls create_order expecting an error, checks that nothing was saved, and returns the message. */
async function refused(args: Record<string, unknown>): Promise<string> {
  const before = await orderCount();
  const result = await callTool(token, "create_order", args);
  expect(result.isError, JSON.stringify(args)).toBe(true);
  expect(await orderCount()).toBe(before);
  return result.content[0]!.text;
}

describe("create_order", () => {
  it("saves the order and its lines at today's catalog price, which later price changes don't touch", async () => {
    const result = await callTool(token, "create_order", {
      customer: "ONE@mart.example",
      items: [{ product: "rice 10KG", quantity: 3 }, { product: "Matches", quantity: 7 }],
      orderDate: "2026-12-01",
    });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(result.structuredContent).toEqual({
      orderId: "SO-1001",
      orderDate: "2026-12-01",
      customer: "One Mart",
      lines: [
        { product: "Rice 10kg", quantity: 3, unitPrice: 19.99 },
        { product: "Matches", quantity: 7, unitPrice: 0.1 },
      ],
      total: 60.67,
    });

    await asOwner((c) => c.query("UPDATE sales.products SET list_price = 25 WHERE org_id = $1 AND product_id = 1", [ORG]));
    const listed = await callTool(token, "list_orders", { from: "2026-12-01", to: "2026-12-01" });
    expect(listed.structuredContent.orders).toEqual([
      { orderId: "SO-1001", orderDate: "2026-12-01", customer: "One Mart", lines: 2, total: 60.67 },
    ]);
  });

  it("uses today when no date is given", async () => {
    const result = await callTool(token, "create_order", { customer: "One Mart", items: [rice] });
    expect(result.structuredContent.orderDate).toBe(new Date().toISOString().slice(0, 10));
  });

  it("gives ten orders made at the same moment ten different numbers", async () => {
    const before = await orderCount();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => callTool(token, "create_order", { customer: "One Mart", items: [rice] })),
    );
    for (const r of results) expect(r.isError, r.content[0]?.text).toBeFalsy();
    expect(new Set(results.map((r) => r.structuredContent.orderId)).size).toBe(10);
    expect(await orderCount()).toBe(before + 10);
  });

  it("leaves no order behind when saving a line fails", async () => {
    // A real database failure, for this company's lines only: the order row is
    // already inserted when Postgres refuses the first line.
    const rule = "test_refuse_lines";
    await asOwner((c) => c.query(`ALTER TABLE sales.order_items ADD CONSTRAINT ${rule} CHECK (org_id <> '${ORG}') NOT VALID`));
    try {
      const message = await refused({ customer: "One Mart", items: [rice] });
      expect(message).toContain("list_orders before trying again");
      // Nothing about the database's insides reaches the model.
      expect(message).not.toContain(rule);
    } finally {
      await asOwner((c) => c.query(`ALTER TABLE sales.order_items DROP CONSTRAINT ${rule}`));
    }
  });

  it("explains an unknown customer or product, and a name two customers share", async () => {
    expect(await refused({ customer: "Nobody", items: [rice] })).toContain('no customer "Nobody"');
    const products = await refused({ customer: "One Mart", items: [rice, { product: "Gold", quantity: 1 }, { product: "Silver", quantity: 1 }] });
    expect(products).toContain('"Gold", "Silver"');
    expect(products).not.toContain('"Rice 10kg"');
    expect(await refused({ customer: "Twin Store", items: [rice] })).toContain("Use the customer's email");
    const byEmail = await callTool(token, "create_order", { customer: "twin-b@mart.example", items: [rice] });
    expect(byEmail.isError).toBeFalsy();
  });

  it("answers the same for another company's customer or product as for one that doesn't exist", async () => {
    const real = await refused({ customer: "Hidden One Mart", items: [rice] });
    const invented = await refused({ customer: "Made Up Mart", items: [rice] });
    expect(real.replace("Hidden One Mart", "X")).toBe(invented.replace("Made Up Mart", "X"));

    const realProduct = await refused({ customer: "One Mart", items: [{ product: "Hidden Matches", quantity: 1 }] });
    const inventedProduct = await refused({ customer: "One Mart", items: [{ product: "Made Up Thing", quantity: 1 }] });
    expect(realProduct.replace("Hidden Matches", "X")).toBe(inventedProduct.replace("Made Up Thing", "X"));
  });

  it.each([
    ["no items", { items: [] }, "at least one product"],
    ["a zero quantity", { items: [{ ...rice, quantity: 0 }] }, "at least 1"],
    ["half a unit", { items: [{ ...rice, quantity: 1.5 }] }, "whole number"],
    ["the same product twice", { items: [rice, { product: "RICE 10kg", quantity: 2 }] }, "listed twice"],
    ["a future date", { items: [rice], orderDate: "2999-01-01" }, "in the future"],
    ["a day that doesn't exist", { items: [rice], orderDate: "2026-02-30" }, "real calendar date"],
  ])("refuses %s and says why", async (_what, args, reason) => {
    expect(await refused({ customer: "One Mart", ...args })).toContain(reason);
  });

  it("ignores a price or a company sent along with the order", async () => {
    const result = await callTool(token, "create_order", {
      customer: "One Mart",
      items: [{ product: "Matches", quantity: 1, unitPrice: 0.01, unit_price: 0.01 }],
      orgId: OTHER,
      org_id: OTHER,
    });
    // Whether extra fields are refused or dropped, they must never be used.
    if (!result.isError) expect(result.structuredContent.lines[0].unitPrice).toBe(0.1);
    const { rows } = await asOwner((c) => c.query("SELECT 1 FROM sales.orders WHERE org_id = $1", [OTHER]));
    expect(rows).toEqual([]);
  });
});

describe("compare_designs after new orders", () => {
  it("compares only the orders that were in the spreadsheet", async () => {
    const org = `org_compare_${crypto.randomUUID().slice(0, 8)}`;
    const user = await createTestUser("member", org);
    await asOwner(async (c) => {
      await c.query(
        `INSERT INTO staging.flat_sales (org_id, order_id, line_no, order_date, customer_name, customer_email, customer_city,
                                         product_name, product_category, unit_price, quantity)
         VALUES ($1, 'SO-1001', 1, '2026-10-01', 'Old Mart', 'old@mart.example', 'Quetta', 'Soap', 'Home', '2.00', '5')`,
        [org],
      );
      await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 1, 'Home')", [org]);
      await c.query("INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) VALUES ($1, 1, 1, 'Soap', 2)", [org]);
      await c.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 1, 'Old Mart', 'old@mart.example', 'Quetta')", [org]);
      await c.query("INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'SO-1001', 1, '2026-10-01')", [org]);
      await c.query("INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price) VALUES ($1, 'SO-1001', 1, 1, 5, 2)", [org]);
    });
    const created = await callTool(user.token, "create_order", { customer: "Old Mart", items: [{ product: "Soap", quantity: 100 }] });
    expect(created.structuredContent.orderId).toBe("SO-1002");

    const compared = await callTool(user.token, "compare_designs", { question: "top_products" });
    expect(compared.structuredContent).toMatchObject({ rows: [{ key: "Soap", flat: 10, normalized: 10, same: true }], differences: 0 });
  });
});
