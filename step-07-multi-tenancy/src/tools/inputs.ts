import { z } from "zod";

// Inputs several tools share, so every tool checks them the same way.
//
// Every tool's inputSchema is a z.strictObject: an input it doesn't know, such as
// an org_id, is refused instead of silently ignored. The company comes only from
// the verified token.

/** A real calendar date as YYYY-MM-DD. */
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, { error: "use a date like 2026-03-01 (YYYY-MM-DD)" })
  .refine(isRealDate, { error: "that isn't a real calendar date" });

// JavaScript reads 2026-02-30 as 2 March instead of refusing it, so check that
// the date comes back unchanged.
function isRealDate(text: string): boolean {
  const date = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(text);
}

export const fromDate = isoDate
  .optional()
  .describe("First day to include (YYYY-MM-DD). Leave it out to start from the first sale.");
export const toDate = isoDate
  .optional()
  .describe("Last day to include (YYYY-MM-DD). Leave it out to go up to the latest sale.");

/** The message for a date range given backwards, or null when the range is fine. */
export function dateRangeProblem(from?: string, to?: string): string | null {
  return from && to && from > to ? `"from" (${from}) is after "to" (${to}). Swap them, or leave one out.` : null;
}

/** " (2026-01-01 to latest)" for a heading, or "" when no range was given. */
export function dateRangeLabel(from?: string, to?: string): string {
  return from || to ? ` (${from ?? "start"} to ${to ?? "latest"})` : "";
}
