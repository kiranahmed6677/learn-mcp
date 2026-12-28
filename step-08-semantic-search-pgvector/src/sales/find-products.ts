import type { Client } from "pg";
import { toVector } from "../embeddings/model.ts";
import { sameModel, type Match } from "../policies/search.ts";

export interface ProductMatch extends Match {
  name: string;
  category: string;
  description: string;
  listPrice: number;
}

/** The company's products whose descriptions are nearest to a need, nearest first. Use closeEnough on the result. */
export async function nearestProducts(client: Client, orgId: string, embedding: number[], model: string, limit = 5): Promise<ProductMatch[]> {
  await sameModel(client, "SELECT 1 FROM sales.products WHERE org_id = $1 AND description_model <> $2 LIMIT 1", orgId, model);
  // A product without an embedded description has no model, so it is left out.
  const { rows } = await client.query<ProductMatch>(
    `SELECT p.name, c.name AS category, p.description, p.list_price::float8 AS "listPrice",
            1 - (p.description_embedding <=> $2::vector) AS similarity
     FROM sales.products p
     JOIN sales.categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_model = $3
     ORDER BY p.description_embedding <=> $2::vector
     LIMIT $4`,
    [orgId, toVector(embedding), model, limit],
  );
  return rows;
}
