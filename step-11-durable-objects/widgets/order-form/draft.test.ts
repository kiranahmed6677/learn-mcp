import { describe, expect, it } from "vitest";
import { ORDER_REFUSED, type OrderFormData } from "../../src/ui/shapes";
import { checkDraft, estimate, readOutcome, startDraft, type Draft } from "./draft";

const data: OrderFormData = {
  products: [{ name: "Rice 10kg", price: 19.99 }, { name: "Matches", price: 0.1 }],
  moreProducts: false,
  customers: [{ name: "One Mart", email: null }, { name: "Twin Store", email: "a@twin.example" }, { name: "Twin Store", email: "b@twin.example" }],
  moreCustomers: false,
  filledIn: { customer: null, items: [], orderDate: null },
  currency: "PKR",
};
const draft = (change: Partial<Draft> = {}): Draft => ({ customer: "one mart", items: [{ product: "rice 10KG", quantity: "3" }], orderDate: "2026-12-01", ...change });
const problems = (change: Partial<Draft>, choices = data) => {
  const checked = checkDraft(draft(change), choices);
  return "problems" in checked ? Object.keys(checked.problems) : [];
};

describe("the order form", () => {
  it("starts with what the user already said, or with one empty line and today", () => {
    expect(startDraft(data, "2026-12-30")).toEqual({ customer: "", items: [{ product: "", quantity: "1" }], orderDate: "2026-12-30" });
    const filledIn = { customer: "One Mart", items: [{ product: "Matches", quantity: 7 }], orderDate: "2026-12-01" };
    expect(startDraft({ ...data, filledIn }, "2026-12-30")).toEqual({ customer: "One Mart", items: [{ product: "Matches", quantity: "7" }], orderDate: "2026-12-01" });
  });

  it("makes an order with only what create_order takes: no price and no company", () => {
    expect(checkDraft(draft(), data)).toEqual({ order: { customer: "one mart", items: [{ product: "rice 10KG", quantity: 3 }], orderDate: "2026-12-01" } });
  });

  it("finds each mistake at its own field", () => {
    expect(problems({ customer: " " })).toEqual(["customer"]);
    expect(problems({ customer: "Nobody" })).toEqual(["customer"]);
    for (const quantity of ["", "0", "1.5", "10001", "abc"]) expect(problems({ items: [{ product: "Matches", quantity }] }), quantity).toEqual(["items.0.quantity"]);
    expect(problems({ items: [{ product: "Matches", quantity: "1" }, { product: "Gold", quantity: "1" }] })).toEqual(["items.1.product"]);
    expect(problems({ items: [{ product: "Matches", quantity: "1" }, { product: "matches", quantity: "1" }] })).toEqual(["items"]);
    expect(problems({ orderDate: "" })).toEqual(["orderDate"]);
    expect(problems({ orderDate: "2999-01-01" })).toEqual(["orderDate"]);
  });

  it("asks for the email when customers share a name", () => {
    expect(checkDraft(draft({ customer: "Twin Store" }), data)).toEqual({ problems: { customer: "Several customers have this name. Use the email: a@twin.example or b@twin.example." } });
    expect(problems({ customer: "b@twin.example" })).toEqual([]);
  });

  it("leaves a name that isn't in a cut-off list to the server", () => {
    const long = { ...data, moreProducts: true, moreCustomers: true };
    expect(problems({ customer: "Nobody", items: [{ product: "Gold", quantity: "1" }] }, long)).toEqual([]);
    expect(estimate(long, [{ product: "Gold", quantity: 1 }])).toBeNull();
  });

  it("adds up in whole cents", () => {
    expect(estimate(data, [{ product: "Rice 10kg", quantity: 3 }, { product: "matches", quantity: 7 }])).toBe(60.67);
  });
});

describe("the answer to Save", () => {
  const order = { customer: "One Mart", items: [{ product: "Matches", quantity: 1 }, { product: "Gold", quantity: 1 }] };
  const failed = (_meta?: Record<string, unknown>) => readOutcome({ isError: true, content: [], ...(_meta ? { _meta } : {}) }, order);

  it("is a refusal only when the server says so, and shows it at the right field", () => {
    expect(failed({ [ORDER_REFUSED]: { reason: "no customer" } })).toMatchObject({ kind: "refused", problems: { customer: expect.any(String) } });
    expect(failed({ [ORDER_REFUSED]: { reason: "no products", missing: ["gold"] } })).toEqual({ kind: "refused", problems: { "items.1.product": "This product isn't in your catalog." } });
  });

  it("is a wait when the user made too many changes, because nothing was saved", () => {
    expect(failed({ [ORDER_REFUSED]: { reason: "wait", retryAfterSeconds: 42 } })).toEqual({ kind: "wait", seconds: 42 });
  });

  it("is unknown in every other case, so nobody is told to simply try again", () => {
    expect(failed()).toEqual({ kind: "unknown" });
    expect(failed({ [ORDER_REFUSED]: "?" })).toEqual({ kind: "unknown" });
    expect(readOutcome({ content: [] }, order)).toEqual({ kind: "unknown" });
  });
});
