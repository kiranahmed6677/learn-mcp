import type { Client } from "pg";
import { toVector } from "../embeddings/model.ts";

/** Something found by meaning, with how close it is: 1 is the same meaning, 0 is unrelated. */
export interface Match {
  similarity: number;
  /** The row holds the exact product code that was asked for. Then the similarity doesn't matter. */
  codeMatch?: boolean;
}

export interface PassageMatch extends Match {
  document: string;
  title: string;
  line: number;
  text: string;
}

/** The saved embeddings came from another model, so comparing them would give nonsense. */
export class OtherModelError extends Error {
  override name = "OtherModelError";
}

/**
 * The company's passages nearest to a question, nearest first, however far away
 * they are. Pass the result through closeEnough before showing it to anybody.
 *
 * <=> is cosine distance (0 is the same direction), and 1 minus it is the
 * similarity. ORDER BY uses the distance itself, because a vector index can only
 * help that form.
 */
export async function nearestPassages(client: Client, orgId: string, embedding: number[], model: string, limit = 3): Promise<PassageMatch[]> {
  await sameModel(client, "SELECT 1 FROM sales.policy_passages WHERE org_id = $1 AND embedding_model <> $2 LIMIT 1", orgId, model);
  const { rows } = await client.query<PassageMatch>(
    `SELECT p.document_id AS document, d.title, p.line, p.content AS text, 1 - (p.embedding <=> $2::vector) AS similarity
     FROM sales.policy_passages p
     JOIN sales.policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND p.embedding_model = $3
     ORDER BY p.embedding <=> $2::vector
     LIMIT $4`,
    [orgId, toVector(embedding), model, limit],
  );
  return rows;
}

/** Fails if any row the query looks at was embedded with another model. */
export async function sameModel(client: Client, sql: string, orgId: string, model: string): Promise<void> {
  if ((await client.query(sql, [orgId, model])).rows.length > 0) throw new OtherModelError("Embedded with another model.");
}

/**
 * Drops everything below the threshold, except an exact code match. An empty result means abstain: the
 * nearest passage is still the wrong one if nothing is near (book lesson 19.15).
 */
export function closeEnough<T extends Match>(matches: T[], threshold: number): T[] {
  return matches.filter((m) => m.codeMatch || m.similarity >= threshold).map((m) => ({ ...m, similarity: Math.round(m.similarity * 1000) / 1000 }));
}
