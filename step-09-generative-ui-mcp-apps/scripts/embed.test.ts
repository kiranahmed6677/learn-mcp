import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BGE_M3, DIMENSIONS, type Embedder } from "../src/embeddings/model.ts";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder.ts";
import { DEMO_ENTERPRISE_ORG_ID, embedCompany, POLICIES_DIR, readPolicies } from "./embed.ts";
import { migrate } from "./migrate.ts";
import { DEMO_ORG_ID } from "./seed-company.ts";
import { connectorServerUrl, createDatabase, dropDatabase, testServerUrl, urlForDatabase } from "./test-database.ts";
import { workersAiOverHttp } from "./workers-ai.ts";

const serverUrl = testServerUrl();
let db: { name: string; url: string };
let connector: string;
const shared = readPolicies(path.join(POLICIES_DIR, "shared"));
const enterprise = readPolicies(path.join(POLICIES_DIR, "enterprise"));

beforeAll(async () => {
  db = await createDatabase(serverUrl, "step09_embed_test");
  await migrate(db.url, undefined, () => {});
  connector = urlForDatabase(connectorServerUrl(), db.name);
});

afterAll(async () => {
  await dropDatabase(serverUrl, db.name);
});

async function asOwner<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  const client = new pg.Client({ connectionString: db.url });
  client.on("error", () => {});
  try {
    await client.connect();
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

const passages = (orgId: string) =>
  asOwner<{ document_id: string; line: number; content: string; size: number; model: string }>(
    `SELECT document_id, line, content, vector_dims(embedding) AS size, embedding_model AS model
     FROM sales.policy_passages WHERE org_id = $1 ORDER BY 1, 2`,
    [orgId],
  );

describe("the policy files", () => {
  it("both companies have the same three documents, with different discount limits", () => {
    const names = ["credit-terms.md", "discounts.md", "returns.md"];
    expect(shared.map((p) => p.documentId)).toEqual(names);
    expect(enterprise.map((p) => p.documentId)).toEqual(names);
    expect(shared[1]!.policy.rules[0]).toEqual({ line: 3, content: "Sales staff may give up to 15% off the list price without approval." });
    expect(enterprise[1]!.policy.rules[0]).toEqual({ line: 3, content: "Account managers may give up to 5% off the list price without approval." });
  });
});

describe("npm run embed", () => {
  it("loads one passage per rule for each company, with its line and 1,024 numbers", async () => {
    expect(await embedCompany(connector, DEMO_ORG_ID, shared, TEST_EMBEDDER)).toEqual({ passages: 12, products: 12 });
    expect(await embedCompany(connector, DEMO_ENTERPRISE_ORG_ID, enterprise, TEST_EMBEDDER)).toEqual({ passages: 12, products: 0 });
    const rows = await passages(DEMO_ORG_ID);
    expect(rows).toHaveLength(12);
    expect(rows.every((r) => r.size === DIMENSIONS && r.model === TEST_EMBEDDER.model)).toBe(true);
    expect(rows.find((r) => r.document_id === "returns.md" && r.line === 4)?.content).toMatch(/^Opened items/);
    expect((await passages(DEMO_ENTERPRISE_ORG_ID)).find((r) => r.document_id === "discounts.md" && r.line === 3)?.content).toContain("5%");
  });

  it("changes nothing when run a second time", async () => {
    const before = await passages(DEMO_ORG_ID);
    await embedCompany(connector, DEMO_ORG_ID, shared, TEST_EMBEDDER);
    expect(await passages(DEMO_ORG_ID)).toEqual(before);
  });

  it("replaces a document's old rules, and leaves the other company alone", async () => {
    const theirs = await passages(DEMO_ENTERPRISE_ORG_ID);
    const policy = { title: "Returns", rules: [{ line: 3, content: "No returns." }] };
    await embedCompany(connector, DEMO_ORG_ID, [{ documentId: "returns.md", policy }], TEST_EMBEDDER);
    const rows = await passages(DEMO_ORG_ID);
    expect(rows.filter((r) => r.document_id === "returns.md").map((r) => r.content)).toEqual(["No returns."]);
    expect(rows).toHaveLength(9);
    expect(await passages(DEMO_ENTERPRISE_ORG_ID)).toEqual(theirs);
  });

  it("saves nothing at all when one embedding can't be saved", async () => {
    const before = await passages(DEMO_ORG_ID);
    const broken: Embedder = { ...TEST_EMBEDDER, embed: async (texts) => texts.map((_, i) => Array<number>(i === texts.length - 1 ? 5 : DIMENSIONS).fill(1)) };
    await expect(embedCompany(connector, DEMO_ORG_ID, shared, broken)).rejects.toThrow("expected 1024 dimensions");
    expect(await passages(DEMO_ORG_ID)).toEqual(before);
  });
});

describe("Workers AI over HTTP", () => {
  const login = { token: "not-a-real-token", accountId: "0".repeat(32) };
  const answering = (status: number, body: unknown) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const send = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return Response.json(typeof body === "function" ? body(JSON.parse(init.body as string)) : body, { status });
    }) as unknown as typeof fetch;
    return { calls, embedder: workersAiOverHttp(login, send) };
  };
  const good = ({ text }: { text: string[] }) => ({ result: { data: text.map((_, i) => Array<number>(DIMENSIONS).fill(i + 1)) } });

  it("asks bge-m3, at most 100 texts at a time, and keeps the order", async () => {
    const { calls, embedder } = answering(200, good);
    const vectors = await embedder.embed(Array<string>(150).fill("rule"));
    expect(calls).toHaveLength(2);
    expect(calls[0]!.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${login.accountId}/ai/run/@cf/baai/bge-m3`);
    expect(vectors.map((v) => v[0])).toEqual([...Array(100).keys(), ...Array(50).keys()].map((i) => i + 1));
    expect(embedder.model).toBe(BGE_M3.model);
  });

  it("refuses an answer with too few embeddings, or with the wrong length", async () => {
    await expect(answering(200, { result: { data: [] } }).embedder.embed(["a"])).rejects.toThrow("0 embeddings for 1 text");
    await expect(answering(200, { result: { data: [[1, 2]] } }).embedder.embed(["a"])).rejects.toThrow("has 2 numbers");
    await expect(answering(200, {}).embedder.embed(["a"])).rejects.toThrow("no embeddings");
  });

  it("explains a refused token without repeating it", async () => {
    const error = await answering(403, { errors: [{ code: 10000, message: `bad ${login.token}` }] }).embedder.embed(["a"]).catch((e: Error) => e);
    expect((error as Error).message).toContain("403 (error code: 10000)");
    expect((error as Error).message).toContain("Workers AI Edit");
    expect((error as Error).message).not.toContain(login.token);
  });
});
