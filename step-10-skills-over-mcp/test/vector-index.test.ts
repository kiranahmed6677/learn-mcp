import type { ServerContext } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db/client";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder";
import { nearestPassages } from "../src/policies/search";
import { asOwner } from "./helpers";

// One vector index holds every company's passages. Here a big company has 200
// passages closer to the question than any of the small company's three. The
// index finds the big company's first, and Postgres then drops them.

const small = `org_index_small_${crypto.randomUUID().slice(0, 8)}`;
const big = `org_index_big_${crypto.randomUUID().slice(0, 8)}`;
const { model } = TEST_EMBEDDER;
let question: number[];

const ctx = { http: { authInfo: { extra: { tenant: { orgId: small, userId: "u", role: "member", tier: "shared", requestId: "r" } } } } } as unknown as ServerContext;
/** So few rows are searched without the index, so these tests forbid every other way. */
const forceIndex = (c: Client) => c.query("SET LOCAL enable_seqscan = off; SET LOCAL enable_bitmapscan = off; SET LOCAL enable_sort = off");
const search = (c: Client) => nearestPassages(c, small, question, model);

beforeAll(async () => {
  question = (await TEST_EMBEDDER.embed(["tea discount"]))[0]!;
  const far = (await TEST_EMBEDDER.embed(["washing clothes", "label printer", "damaged photo"])).map((e) => JSON.stringify(e));
  await asOwner(async (c) => {
    await c.query("INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, 'a.md', 'A'), ($2, 'a.md', 'LEAK')", [small, big]);
    await c.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       SELECT $1, 'a.md', g, 'LEAK ' || g, $2::vector + (SELECT array_agg((random() - 0.5) * 0.01) FROM generate_series(1, 1024) WHERE g = g)::vector, $3
       FROM generate_series(1, 200) g`,
      [big, JSON.stringify(question), model],
    );
    await c.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       SELECT $1, 'a.md', n, 'Rule ' || n, e::vector, $3 FROM unnest($2::text[]) WITH ORDINALITY AS t (e, n)`,
      [small, far, model],
    );
  });
});

describe("the vector index", () => {
  it("gives a small company all its results, although a big one's are closer", async () => {
    const found = await forTenant(ctx, async (c) => {
      await forceIndex(c);
      return search(c);
    });
    expect(found.map((p) => p.text).sort()).toEqual(["Rule 1", "Rule 2", "Rule 3"]);
  });

  it("would lose them without hnsw.iterative_scan, so the test above means something", async () => {
    const found = await forTenant(ctx, async (c) => {
      await forceIndex(c);
      await c.query("SET LOCAL hnsw.iterative_scan = off");
      return search(c);
    });
    expect(found.length).toBeLessThan(3);
  });

  it("is really used by this query when nothing else is allowed", async () => {
    const plan = await forTenant(ctx, async (c) => {
      await forceIndex(c);
      let explained = "";
      const spy = { query: async (sql: string, params: unknown[]) => {
        if (sql.includes("<=>")) explained = JSON.stringify((await c.query(`EXPLAIN ${sql}`, params)).rows);
        return { rows: [] };
      } } as unknown as Client;
      await search(spy);
      return explained;
    });
    expect(plan).toContain("policy_passages_embedding");
  });
});
