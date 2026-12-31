import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { asEnterpriseOwner, asOwner } from "./helpers";

// The tables behind search by meaning (migration 0010). Row-level security and
// rights are checked with every other table's, in data-matrix.test.ts,
// database-rules.test.ts and connector-role.test.ts.

const DEMO = "org_demo_stockroom";
const ORG = "org_policy_tables";
const OTHER = "org_policy_tables_other";

/** `length` numbers with a 1 in one place, written the way pgvector reads them. */
const vector = (place: number, length = 1024) => `[${Array.from({ length }, (_, i) => (i === place ? 1 : 0)).join(",")}]`;

/** Runs fn as the owner with one document in place, then rolls back, so tests don't meet. */
const withDocument = <T>(fn: (c: Client) => Promise<T>): Promise<T> =>
  asOwner(async (c) => {
    await c.query("BEGIN");
    try {
      await c.query("INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, 'returns.md', 'Returns')", [ORG]);
      return await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  });

const addPassage = (c: Client, { org = ORG, line = 3, content = "A rule.", embedding = vector(0), model = "test" } = {}) =>
  c.query(
    `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
     VALUES ($1, 'returns.md', $2, $3, $4::vector, $5)`,
    [org, line, content, embedding, model],
  );

describe("policy passages", () => {
  it("finds the nearest passage first, by cosine distance", async () => {
    await withDocument(async (c) => {
      await addPassage(c, { line: 3, embedding: vector(0) });
      await addPassage(c, { line: 4, embedding: vector(1) });
      const { rows } = await c.query(
        `SELECT line, 1 - (embedding <=> $2::vector) AS similarity FROM sales.policy_passages
         WHERE org_id = $1 ORDER BY embedding <=> $2::vector`,
        [ORG, vector(1)],
      );
      expect(rows).toEqual([{ line: 4, similarity: 1 }, { line: 3, similarity: 0 }]);
    });
  });

  it.each([768, 1023, 1025])("refuses an embedding with %i numbers", async (length) => {
    await withDocument((c) => expect(addPassage(c, { embedding: vector(0, length) })).rejects.toThrow("expected 1024 dimensions"));
  });

  it("can't belong to another company's document", async () => {
    await withDocument((c) => expect(addPassage(c, { org: OTHER })).rejects.toThrow(/foreign key/));
  });

  it("refuses the same line twice, an empty text, a line below 1 and a missing model name", async () => {
    await withDocument(async (c) => {
      await addPassage(c);
      await c.query("SAVEPOINT one");
      for (const [bad, reason] of [
        [{}, /duplicate key/],
        [{ line: 4, content: "  " }, /check constraint/],
        [{ line: 0 }, /check constraint/],
        [{ line: 4, model: "" }, /check constraint/],
      ] as const) {
        await expect(addPassage(c, bad)).rejects.toThrow(reason);
        await c.query("ROLLBACK TO SAVEPOINT one");
      }
    });
  });

  it.each(["Returns.md", "returns", "../returns.md", "a b.md", ""])("refuses %j as a document name", async (name) => {
    await withDocument((c) =>
      expect(c.query("INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, $2, 'X')", [ORG, name])).rejects.toThrow(/check constraint/),
    );
  });
});

describe("product descriptions", () => {
  it.each([["shared", asOwner], ["enterprise", asEnterpriseOwner]] as const)("the %s database describes all 12 sample products, not embedded yet", async (_name, inDatabase) => {
    const { rows } = await inDatabase((c) =>
      c.query("SELECT count(*)::int AS products, count(description)::int AS described, count(description_embedding)::int AS embedded FROM sales.products WHERE org_id = $1", [DEMO]),
    );
    expect(rows).toEqual([{ products: 12, described: 12, embedded: 0 }]);
  });

  it("refuses an embedding without its model or its text", async () => {
    for (const change of ["description_embedding = $2::vector", "description_embedding = $2::vector, description_model = 'test', description = NULL"]) {
      await asOwner((c) =>
        expect(c.query(`UPDATE sales.products SET ${change} WHERE org_id = $1 AND name = 'Sugar 5kg'`, [DEMO, vector(0)])).rejects.toThrow("products_description_embedded"),
      );
    }
  });
});
