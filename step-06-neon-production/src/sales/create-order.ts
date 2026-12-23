import type { Client } from "pg";

// Records one order. Call it inside forTenant with { write: true }, whose
// transaction saves the order and its lines together or not at all.

export interface NewOrder {
  /** A customer's email or full name. */
  customer: string;
  items: { product: string; quantity: number }[];
  orderDate: string;
}

export interface CreatedOrder {
  orderId: string;
  orderDate: string;
  customer: string;
  lines: { product: string; quantity: number; unitPrice: number }[];
  total: number;
}

export type CreateOrderResult =
  | { ok: true; order: CreatedOrder }
  | { ok: false; reason: "no customer" }
  | { ok: false; reason: "several customers" }
  | { ok: false; reason: "no products"; missing: string[] };

const CUSTOMER_SQL = `
  SELECT customer_id AS id, name, lower(email) = lower($2) AS by_email
  FROM sales.customers
  WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2))
  ORDER BY by_email DESC LIMIT 2`;

const PRODUCTS_SQL = `
  SELECT product_id AS id, name FROM sales.products
  WHERE org_id = $1 AND lower(name) = ANY(SELECT lower(n) FROM unnest($2::text[]) n)`;

// Two people ordering at the same moment must not get the same number. This
// lock makes the second wait until the first has committed. It is per company,
// and Postgres releases it at the end of the transaction, so it also works
// through Hyperdrive, which lends a connection for one transaction only.
const LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtextextended('order number:' || $1, 0))";

const NEXT_NUMBER_SQL = `
  SELECT 'SO-' || (coalesce(max(substring(order_id FROM 4)::numeric), 1000) + 1) AS "orderId"
  FROM sales.orders WHERE org_id = $1`;

const INSERT_ORDER_SQL = "INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)";

// unit_price is copied from today's catalog price, inside the database: the
// price is never something the model or the user can send. The copy stays as it
// is when the catalog changes later (see migration 0005).
const INSERT_LINES_SQL = `
  INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
  SELECT $1, $2, i.line_no, p.product_id, i.quantity, p.list_price
  FROM unnest($3::bigint[], $4::int[]) WITH ORDINALITY AS i(product_id, quantity, line_no)
  JOIN sales.products p ON p.org_id = $1 AND p.product_id = i.product_id
  RETURNING line_no, unit_price::float8 AS "unitPrice"`;

/** orgId comes from forTenant (the verified token), never from the order itself. */
export async function createOrder(client: Client, orgId: string, input: NewOrder): Promise<CreateOrderResult> {
  const customers = (await client.query<{ id: string; name: string; by_email: boolean }>(CUSTOMER_SQL, [orgId, input.customer])).rows;
  const customer = customers[0];
  if (!customer) return { ok: false, reason: "no customer" };
  // An email belongs to one customer, but two customers can share a name.
  if (customers.length > 1 && !customer.by_email) return { ok: false, reason: "several customers" };

  const names = input.items.map((i) => i.product);
  const products = (await client.query<{ id: string; name: string }>(PRODUCTS_SQL, [orgId, names])).rows;
  // Upper or lower case doesn't matter, but the exact spelling wins if both exist.
  const chosen = names.map(
    (name) => products.find((p) => p.name === name) ?? products.find((p) => p.name.toLowerCase() === name.toLowerCase()),
  );
  const missing = names.filter((_, i) => !chosen[i]);
  if (missing.length > 0) return { ok: false, reason: "no products", missing };

  await client.query(LOCK_SQL, [orgId]);
  const { orderId } = (await client.query<{ orderId: string }>(NEXT_NUMBER_SQL, [orgId])).rows[0]!;
  await client.query(INSERT_ORDER_SQL, [orgId, orderId, customer.id, input.orderDate]);
  const inserted = (
    await client.query<{ line_no: number; unitPrice: number }>(INSERT_LINES_SQL, [
      orgId,
      orderId,
      chosen.map((p) => p!.id),
      input.items.map((i) => i.quantity),
    ])
  ).rows;
  // A product deleted a moment ago would silently leave a line out. Throwing
  // rolls the whole order back.
  if (inserted.length !== input.items.length) throw new Error("not every order line was saved");

  const lines = input.items.map((item, i) => ({
    product: chosen[i]!.name,
    quantity: item.quantity,
    unitPrice: inserted.find((r) => r.line_no === i + 1)!.unitPrice,
  }));
  // Add up whole cents, because 0.1 + 0.2 isn't exactly 0.3 in JavaScript.
  const cents = lines.reduce((sum, l) => sum + Math.round(l.unitPrice * 100) * l.quantity, 0);
  return { ok: true, order: { orderId, orderDate: input.orderDate, customer: customer.name, lines, total: cents / 100 } };
}
