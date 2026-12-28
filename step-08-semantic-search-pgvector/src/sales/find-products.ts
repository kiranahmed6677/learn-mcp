import type { Client } from "pg";
import { toVector } from "../embeddings/model.ts";
import { sameModel, type Match } from "../policies/search.ts";

export interface ProductMatch extends Match {
  name: string;
  category: string;
  description: string;
  listPrice: number;
  codeMatch: boolean;
}

/**
 * The product codes in a text, such as TLP-4471: two or more letters, then a
 * digit. "24-pack" and "2kg" start with a digit, so they aren't codes.
 */
export function codesIn(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/(?<![\p{L}\d-])\p{L}{2,}-?\d[\p{L}\d]*(?:-[\p{L}\d]+)*/gu) ?? [])];
}

/**
 * The company's products whose descriptions are nearest to a need, nearest first.
 * Use closeEnough on the result.
 *
 * Products that hold one of `codes` (from codesIn) come before the rest. A code
 * has no meaning to embed, so search by meaning alone missed one of the three in
 * evals/product-codes.json. A need without a code is searched by meaning only.
 */
export async function nearestProducts(client: Client, orgId: string, embedding: number[], model: string, codes: string[] = [], limit = 5): Promise<ProductMatch[]> {
  await sameModel(client, "SELECT 1 FROM sales.products WHERE org_id = $1 AND description_model <> $2 LIMIT 1", orgId, model);
  // A product without an embedded description has no model, so it is left out.
  const { rows } = await client.query<ProductMatch>(
    `SELECT p.name, c.name AS category, p.description, p.list_price::float8 AS "listPrice",
            1 - (p.description_embedding <=> $2::vector) AS similarity,
            lower(p.name || ' ' || p.description) ~ ANY ($5::text[]) AS "codeMatch"
     FROM sales.products p
     JOIN sales.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY "codeMatch" DESC, p.description_embedding <=> $2::vector
     LIMIT $4`,
    // The whole code only, so TLP-44 doesn't match TLP-4471. A code holds just
    // letters, digits and -, so nothing in it is special in a pattern.
    [orgId, toVector(embedding), model, limit, codes.map((code) => `(^|[^[:alnum:]-])${code}($|[^[:alnum:]-])`)],
  );
  return rows;
}
