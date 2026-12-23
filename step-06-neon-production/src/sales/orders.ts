import { createHash } from "node:crypto";
import { z } from "zod";
import { isoDate } from "../tools/inputs";

// The queries and the cursor behind list_orders.
//
// Why a cursor and not page numbers: "skip 20 rows" goes wrong as soon as
// somebody adds an order, because every row moves down and one is shown twice.
// The cursor says "continue after this order", which stays true.

// Both queries take the same first parameters:
//   $1  the company (org_id), always from forTenant (the verified token), never from input
//   $2  first day, $3  last day, $4  part of a customer name, $5  part of a
//       product name; each is NULL when that filter isn't used
const MATCHING = `
  FROM sales.orders o
  JOIN sales.customers cu ON cu.org_id = $1 AND cu.customer_id = o.customer_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR position(lower($4::text) IN lower(cu.name)) > 0)
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1 FROM sales.order_items i
      JOIN sales.products p ON p.org_id = $1 AND p.product_id = i.product_id
      WHERE i.org_id = $1 AND i.order_id = o.order_id
        AND position(lower($5::text) IN lower(p.name)) > 0))`;

export const COUNT_ORDERS_SQL = `SELECT count(*)::int AS n ${MATCHING}`;

/** $6 and $7: the last order of the previous page (NULL for the first page). $8: how many rows. */
export const LIST_ORDERS_SQL = `
  WITH page AS (
    SELECT o.order_id, o.order_date, cu.name AS customer
    ${MATCHING}
      AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
    ORDER BY o.order_date DESC, o.order_id DESC
    LIMIT $8
  )
  SELECT page.order_id AS "orderId", page.order_date::text AS "orderDate", page.customer,
         items.lines, items.total
  FROM page
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS lines, coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
    FROM sales.order_items i
    WHERE i.org_id = $1 AND i.order_id = page.order_id
  ) items
  ORDER BY page.order_date DESC, page.order_id DESC`;

export interface OrderFilters {
  from?: string | undefined;
  to?: string | undefined;
  customer?: string | undefined;
  product?: string | undefined;
}

/** $1 to $5 of both queries. */
export function filterParams(orgId: string, f: OrderFilters): (string | null)[] {
  return [orgId, f.from ?? null, f.to ?? null, f.customer ?? null, f.product ?? null];
}

// What a cursor holds. No company: that always comes from the token, so a
// cursor copied from another company only marks a place in your own list.
const cursorSchema = z.object({
  date: isoDate,
  id: z.string().max(40).regex(/^SO-[0-9]+$/),
  filters: z.string(), // a fingerprint of the filters this list was made with
});

export function encodeCursor(last: { orderDate: string; orderId: string }, filters: OrderFilters): string {
  const cursor: z.infer<typeof cursorSchema> = { date: last.orderDate, id: last.orderId, filters: fingerprint(filters) };
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

export type CursorResult = { ok: true; date: string; id: string } | { ok: false; reason: "damaged" | "other filters" };

export function decodeCursor(text: string, filters: OrderFilters): CursorResult {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "damaged" };
  }
  const parsed = cursorSchema.safeParse(json);
  if (!parsed.success) return { ok: false, reason: "damaged" };
  if (parsed.data.filters !== fingerprint(filters)) return { ok: false, reason: "other filters" };
  return { ok: true, date: parsed.data.date, id: parsed.data.id };
}

// Not a security check, only a way to notice a cursor used with other filters.
function fingerprint(f: OrderFilters): string {
  const parts = [f.from, f.to, f.customer?.toLowerCase(), f.product?.toLowerCase()].map((v) => v ?? null);
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url").slice(0, 12);
}
