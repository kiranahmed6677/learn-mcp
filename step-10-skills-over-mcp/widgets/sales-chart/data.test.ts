import { describe, expect, it } from "vitest";
import type { SalesSummary } from "../../src/ui/shapes";
import { compact, monthName, today } from "../shared/format";
import { axisTicks, bestAndLowest, everyMonth } from "./data";

const sales = (revenues: Record<string, number>, more: Partial<SalesSummary> = {}): SalesSummary => ({
  groupBy: "month",
  period: { from: null, to: null },
  totals: { orders: 1, revenue: 1, averageOrderValue: 1 },
  rows: Object.entries(revenues).map(([month, revenue]) => ({ month, orders: 1, revenue })),
  moreRows: false,
  currency: null,
  ...more,
});
const list = (summary: SalesSummary, now = "2026-12-30") => everyMonth(summary, now).months.map((m) => `${m.month} ${m.revenue}`);

describe("months of the sales chart", () => {
  it("shows a month without sales as zero, also over a new year", () => {
    expect(list(sales({ "2025-11": 5, "2026-02": 7 }))).toEqual(["2025-11 5", "2025-12 0", "2026-01 0", "2026-02 7"]);
  });

  it("fills up to the edges of the period, but not into the future", () => {
    const period = { from: "2026-01-01", to: "2026-12-31" };
    expect(list(sales({ "2026-03": 5 }, { period }), "2026-04-10")).toEqual(["2026-01 0", "2026-02 0", "2026-03 5", "2026-04 0"]);
  });

  it("doesn't call months zero that the tool left out", () => {
    const cut = everyMonth(sales({ "2026-03": 5 }, { period: { from: "2026-01-01", to: null }, moreRows: true }), "2026-12-30");
    expect(cut).toMatchObject({ months: [{ month: "2026-03" }], cut: true });
  });

  it("keeps the latest 24 at most, and says so", () => {
    const { months, cut } = everyMonth(sales({ "1999-01": 5, "2026-03": 7 }), "2026-12-30");
    expect([months.length, months[0]!.month, months.at(-1)!.month, cut]).toEqual([24, "2024-04", "2026-03", true]);
  });

  it("marks the best and the lowest month, but never an unfinished one as the lowest", () => {
    const { months } = everyMonth(sales({ "2026-01": 5, "2026-02": 9, "2026-03": 3, "2026-04": 1 }), "2026-04-02");
    expect(months.map((m) => m.partial)).toEqual([false, false, false, true]);
    expect(bestAndLowest(months)).toEqual({ best: 1, lowest: 2 });
    expect(bestAndLowest(months.slice(0, 1))).toBeNull();
    expect(bestAndLowest(everyMonth(sales({ "2026-01": 5, "2026-02": 5 }), "2026-12-30").months)).toBeNull();
  });

  it("counts a month as unfinished when the period cuts it", () => {
    const { months } = everyMonth(sales({ "2026-01": 5, "2026-02": 9, "2026-03": 3 }, { period: { from: "2026-01-15", to: "2026-03-31" } }), "2026-12-30");
    expect(months.map((m) => m.partial)).toEqual([true, false, false]);
  });

  it("picks round numbers for the axis that reach the highest value", () => {
    expect(axisTicks(902_250)).toEqual([0, 250_000, 500_000, 750_000, 1_000_000]);
    expect(axisTicks(0)).toEqual([0]);
    for (const highest of [0.3, 7, 99, 1000, 123_456_789]) {
      const ticks = axisTicks(highest);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(highest);
      expect(ticks.length).toBeLessThanOrEqual(6);
    }
  });
});

it("writes months, short amounts and today's date", () => {
  expect([monthName("2026-03", "en-US"), compact(1_250_000, "en-US"), compact(950.5, "en-US")]).toEqual(["March 2026", "1.3M", "950.5"]);
  expect(today(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
});
