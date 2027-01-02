import type { Client } from "pg";
import type { OrderFormData } from "../ui/shapes";

// The choices in the order form: the company's own products and customers. Read
// only, and call it inside forTenant.

/** More than this makes a long list to scroll through, and a big answer for the model to read. */
const MAX_CHOICES = 100;

// What the user already named comes first, so it is there even in a long catalog.
// One row more than the limit, to know whether something was left out.
const PRODUCTS_SQL = `
  SELECT name, list_price::float8 AS price
  FROM sales.products
  WHERE org_id = $1
  ORDER BY lower(name) = ANY(SELECT lower(n) FROM unnest($2::text[]) n) DESC, name
  LIMIT $3`;

// An email is personal data, so it is given only where it is needed: to tell
// apart customers of this company who share a name.
const CUSTOMERS_SQL = `
  SELECT name, CASE WHEN count(*) OVER (PARTITION BY lower(name)) > 1 THEN email END AS email
  FROM sales.customers
  WHERE org_id = $1
  ORDER BY lower(name) = lower($2) OR lower(email) = lower($2) DESC, name, email
  LIMIT $3`;

type Choices = Pick<OrderFormData, "products" | "moreProducts" | "customers" | "moreCustomers">;

/** orgId comes from forTenant (the verified token), never from the input. */
export async function orderFormChoices(client: Client, orgId: string, named: { customer: string; products: string[] }): Promise<Choices> {
  const products = (await client.query<Choices["products"][number]>(PRODUCTS_SQL, [orgId, named.products, MAX_CHOICES + 1])).rows;
  const customers = (await client.query<Choices["customers"][number]>(CUSTOMERS_SQL, [orgId, named.customer, MAX_CHOICES + 1])).rows;
  return {
    products: products.slice(0, MAX_CHOICES),
    moreProducts: products.length > MAX_CHOICES,
    customers: customers.slice(0, MAX_CHOICES),
    moreCustomers: customers.length > MAX_CHOICES,
  };
}
