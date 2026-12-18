import { z } from "zod";

/** One cell of a result: Postgres numbers, text and NULLs, as JSON values. */
export const cellSchema = z.union([z.string(), z.number(), z.null()]);
export type Row = Record<string, z.infer<typeof cellSchema>>;

/**
 * A small Markdown table for the text part of a result, so a client that
 * ignores structuredContent still shows the answer. Capped to keep it short.
 */
export function markdownTable(rows: Row[], max = 20): string {
  if (rows.length === 0) return "(no rows)";
  const columns = Object.keys(rows[0]!);
  const line = (cells: unknown[]) => `| ${cells.map((c) => (c === null ? "—" : String(c))).join(" | ")} |`;
  const body = rows.slice(0, max).map((r) => line(columns.map((c) => r[c])));
  const more = rows.length > max ? `\n…and ${rows.length - max} more row(s) in structuredContent.` : "";
  return [line(columns), line(columns.map(() => "---")), ...body].join("\n") + more;
}
