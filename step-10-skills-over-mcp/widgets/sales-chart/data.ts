import type { SalesSummary } from "../../src/ui/shapes";

// From the tool's rows to what the chart draws. The server has done the adding up.

const MAX_MONTHS = 24;

export interface Month {
  month: string; // 2026-03
  orders: number;
  revenue: number;
  /** Only part of the month is counted, so it can't fairly be called the lowest. */
  partial: boolean;
}

const nextMonth = (month: string) => {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, "0")}`;
};
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);

/**
 * Every month in time order. The tool only returns months with sales, so the
 * empty ones are filled in with zero: leaving them out would hide a bad month.
 */
export function everyMonth({ rows, period, moreRows }: SalesSummary, today: string): { months: Month[]; cut: boolean } {
  const sold = new Map(rows.map((row) => [String(row.month), row]));
  const known = [...sold.keys()].sort();
  if (known.length === 0) return { months: [], cut: false };

  // Up to the edges of the period asked for, but never into the future, and not
  // before the first row when the tool left earlier months out.
  let first = known[0]!;
  let last = known.at(-1)!;
  const asked = { from: period.from?.slice(0, 7), to: period.to?.slice(0, 7) };
  if (asked.from && !moreRows && asked.from < first) first = asked.from;
  const end = asked.to && asked.to < today.slice(0, 7) ? asked.to : today.slice(0, 7);
  if (asked.to && end > last) last = end;

  // Keep only the latest ones, so a far-off start date can't make thousands of columns.
  let months: Month[] = [];
  let cut = moreRows;
  for (let month = first; month <= last; month = nextMonth(month)) {
    const row = sold.get(month);
    months.push({
      month,
      orders: Number(row?.orders ?? 0),
      revenue: Number(row?.revenue ?? 0),
      partial: (period.from ?? "") > `${month}-01` || (period.to ?? "9999") < lastDay(month) || today < lastDay(month),
    });
    if (months.length > MAX_MONTHS) {
      months = months.slice(1);
      cut = true;
    }
  }
  return { months, cut };
}

/** The best month, and the lowest of the complete ones. Null when there is nothing to compare. */
export function bestAndLowest(months: Month[]): { best: number; lowest: number } | null {
  const complete = months.map((_, i) => i).filter((i) => !months[i]!.partial);
  if (months.length < 2 || complete.length === 0) return null;
  const best = months.reduce((top, m, i) => (m.revenue > months[top]!.revenue ? i : top), 0);
  const lowest = complete.reduce((low, i) => (months[i]!.revenue < months[low]!.revenue ? i : low), complete[0]!);
  return months[best]!.revenue === months[lowest]!.revenue ? null : { best, lowest };
}

/** Round numbers for the axis, from 0 to at least the highest value. */
export function axisTicks(highest: number): number[] {
  if (highest <= 0) return [0];
  const rough = highest / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => n >= rough)!;
  const ticks = [0];
  while (ticks.at(-1)! < highest) ticks.push(ticks.length * step);
  return ticks;
}
