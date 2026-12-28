import type { Client } from "pg";
import { toVector } from "../embeddings/model.ts";
import type { Policy } from "./parse.ts";

/**
 * Saves a document for a company and replaces its earlier version. Call it inside
 * a transaction with the company set (forTenant in the Worker): then readers see
 * the old version or the new one, never half of each. Returns how many rules the
 * earlier version had: 0 for a new document.
 */
export async function savePolicy(client: Client, orgId: string, documentId: string, policy: Policy, embeddings: number[][], model: string): Promise<{ replacedRules: number }> {
  if (embeddings.length !== policy.rules.length) throw new Error("Every rule needs its own embedding.");
  // First, because it locks the document's row: two people replacing the same
  // document take turns, and their rules don't mix.
  await client.query(
    `INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
    [orgId, documentId, policy.title],
  );
  const old = await client.query("DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, documentId]);
  await client.query(
    `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     SELECT $1, $2, r.line, r.content, r.embedding::vector, $6
     FROM unnest($3::int[], $4::text[], $5::text[]) AS r (line, content, embedding)`,
    [orgId, documentId, policy.rules.map((r) => r.line), policy.rules.map((r) => r.content), embeddings.map(toVector), model],
  );
  return { replacedRules: old.rowCount ?? 0 };
}
