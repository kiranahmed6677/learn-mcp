import { describe, expect, it } from "vitest";
import type { OrdersPage } from "../../src/ui/shapes";
import { day, money, safeLocale, withCurrency } from "../shared/format";
import { nextArguments, rangeLabel } from "./paging";

const page = (orders: number, matchingOrders = 45): OrdersPage => ({
  orders: Array.from({ length: orders }, (_, i) => ({ orderId: `SO-${i}`, orderDate: "2026-03-01", customer: "Tea House", lines: 1, total: 1 })),
  matchingOrders,
  nextCursor: null,
  currency: null,
});

describe("orders table paging", () => {
  it("asks for the next page with the same filters and the new cursor", () => {
    expect(nextArguments({ customer: "bilal", limit: 10, cursor: "old" }, "new")).toEqual({ customer: "bilal", limit: 10, cursor: "new" });
    expect(nextArguments(null, "new")).toEqual({ cursor: "new" });
  });

  it("sends nothing but known filters, so never a company", () => {
    expect(nextArguments({ org_id: "org_other", userId: "u1", from: "2026-01-01" }, "new")).toEqual({ from: "2026-01-01", cursor: "new" });
  });

  it("says which orders are on the screen", () => {
    const pages = [page(20), page(20), page(5)];
    expect(pages.map((_, i) => rangeLabel(pages, i, true))).toEqual(["Orders 1 to 20 of 45", "Orders 21 to 40 of 45", "Orders 41 to 45 of 45"]);
    expect(rangeLabel(pages, 0, false)).toBe("20 of 45 orders");
  });
});

describe("dates and amounts", () => {
  it("writes them in the chat app's language", () => {
    expect(money(1250.5, "en-US")).toBe("1,250.50");
    expect(day("2026-03-01", "en-GB")).toBe("1 Mar 2026");
  });

  it("survives a language code that isn't one", () => {
    expect(safeLocale("en-gb")).toBe("en-GB");
    expect(safeLocale("en_US")).toBeUndefined();
    expect(safeLocale(undefined)).toBeUndefined();
  });

  it("names a currency only when it is known", () => {
    expect(withCurrency("Total", "PKR")).toBe("Total (PKR)");
    expect(withCurrency("Total", null)).toBe("Total");
  });
});
