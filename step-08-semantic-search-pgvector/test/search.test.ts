import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder";
import { parsePolicy } from "../src/policies/parse";
import { savePolicy } from "../src/policies/save";
import { codesIn } from "../src/sales/find-products";
import { closeEnough } from "../src/policies/search";
import { asEnterpriseOwner, asOwner, callTool, createTestUser, makeEnterprise, type TestUser } from "./helpers";

// Search by meaning, through the real tools. The stand-in embedder knows a short
// word list, so these prove the citing, the abstaining and the walls between
// companies. How well the real model searches is measured by the question set.

const RETURNS = `# Returns

1. Unopened items can be returned within 14 days.
2. Opened items can't be returned.
3. Report damaged goods with a photo.
4. The buyer pays for a return.`;
const OFF_TOPIC = "Where can visitors park a bicycle?";

const newOrg = (name: string) => `org_${name}_${crypto.randomUUID().slice(0, 8)}`;

/** Saves a document as the owner, embedded with the stand-in unless `model` says otherwise. */
async function addDocument(orgId: string, name: string, text: string, { inDatabase = asOwner, model = TEST_EMBEDDER.model } = {}): Promise<void> {
  const policy = parsePolicy(text);
  const embeddings = await TEST_EMBEDDER.embed(policy.rules.map((r) => r.content));
  await inDatabase((c) => savePolicy(c, orgId, name, policy, embeddings, model));
}

async function addProducts(orgId: string, products: [name: string, description: string | null][]): Promise<void> {
  await asOwner(async (c) => {
    await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, 1, 'Things')", [orgId]);
    for (const [name, description] of products) {
      const embedding = description === null ? null : JSON.stringify((await TEST_EMBEDDER.embed([description]))[0]);
      await c.query(
        `INSERT INTO sales.products (org_id, category_id, name, list_price, description, description_embedding, description_model)
         VALUES ($1, 1, $2, 9.5, $3, $4::vector, $5)`,
        [orgId, name, description, embedding, embedding && TEST_EMBEDDER.model],
      );
    }
  });
}

let us: TestUser;
let them: TestUser;
beforeAll(async () => {
  us = await createTestUser("member", newOrg("search_us"));
  them = await createTestUser("member", newOrg("search_them"));
  await addDocument(us.orgId, "returns.md", RETURNS);
  await addDocument(them.orgId, "secrets.md", "# LEAK\n\n1. LEAK: a bulk pallet discount.\n2. LEAK: opened items can be returned.");
  await addProducts(us.orgId, [["Label Printer", "Prints shipping labels and barcodes."], ["Washing Powder", "Cleans clothes."], ["Mystery Box", null]]);
  await addProducts(them.orgId, [["LEAK Kettle", "Tea for thirsty people."]]);
}, 60_000);

afterEach(() => vi.restoreAllMocks());

describe("search_sales_policy", () => {
  it("cites the document and line, nearest first, at most three", async () => {
    const result = await callTool(us.token, "search_sales_policy", { question: "The box is open. Can they send it back?" });
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    const { abstained, passages } = result.structuredContent;
    expect(abstained).toBe(false);
    expect(passages[0]).toEqual({ document: "returns.md", title: "Returns", line: 4, text: "Opened items can't be returned.", similarity: expect.any(Number) });
    expect(passages.length).toBeLessThanOrEqual(3);
    const similarities = passages.map((p: { similarity: number }) => p.similarity);
    expect(similarities).toEqual([...similarities].sort((a, b) => b - a));
    expect(Math.min(...similarities)).toBeGreaterThanOrEqual(TEST_EMBEDDER.threshold);
    // A client that shows only the text still gets the citation.
    expect(result.content[0]!.text).toContain("returns.md, line 4");
  });

  it("abstains when nothing is close: no passages, and the model is told to say so", async () => {
    const result = await callTool(us.token, "search_sales_policy", { question: OFF_TOPIC });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(result.structuredContent.message).toContain("the policies don't cover it");
    expect(result.content[0]!.text).not.toContain("returns.md");
  });

  it("never returns another company's passage, even when it is the closest one there is", async () => {
    const question = "Is there a bulk pallet discount?";
    const theirs = await callTool(them.token, "search_sales_policy", { question });
    expect(theirs.structuredContent.passages[0].text).toContain("LEAK"); // it really is a close match
    const ours = await callTool(us.token, "search_sales_policy", { question });
    expect(ours.structuredContent).toMatchObject({ abstained: true, passages: [] });
    // Both companies have a rule on this one, and each gets its own.
    const both = { question: "Can opened items be returned?" };
    expect(JSON.stringify(await callTool(us.token, "search_sales_policy", both))).not.toContain("LEAK");
    expect((await callTool(them.token, "search_sales_policy", both)).structuredContent.passages[0].text).toBe("LEAK: opened items can be returned.");
  });

  it("an enterprise company searches its own database, not its leftovers in the shared one", async () => {
    const enterprise = await createTestUser("member", newOrg("search_ent"));
    await makeEnterprise(enterprise.orgId);
    await addDocument(enterprise.orgId, "returns.md", "# Returns\n1. Opened items can be returned if faulty.", { inDatabase: asEnterpriseOwner });
    await addDocument(enterprise.orgId, "returns.md", "# LEAK\n1. LEAK: opened items can be returned.");
    const { structuredContent } = await callTool(enterprise.token, "search_sales_policy", { question: "Can opened items be returned?" });
    expect(structuredContent.passages.map((p: { text: string }) => p.text)).toEqual(["Opened items can be returned if faulty."]);
  });

  it("abstains for a company with no documents yet", async () => {
    const empty = await createTestUser("member", newOrg("search_empty"));
    expect((await callTool(empty.token, "search_sales_policy", { question: "Can opened items be returned?" })).structuredContent.abstained).toBe(true);
  });

  it("refuses to compare embeddings of two models", async () => {
    const old = await createTestUser("member", newOrg("search_old"));
    await addDocument(old.orgId, "returns.md", RETURNS);
    await addDocument(old.orgId, "old.md", RETURNS, { model: "another-model" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await callTool(old.token, "search_sales_policy", { question: "Can opened items be returned?" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("npm run embed");
  });

  it("says so when the model fails, and logs the company but never the question", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(TEST_EMBEDDER, "embed").mockRejectedValue(new Error("upstream said: my private question"));
    const result = await callTool(us.token, "search_sales_policy", { question: "my private question" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Try again");
    expect(result.content[0]!.text).not.toContain("private");
    expect(JSON.stringify(log.mock.calls)).toContain(us.orgId);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  });

  it.each([{ question: "" }, { question: "  a " }, { question: "x".repeat(501) }, {}])("refuses a question it can't use", async (args) => {
    expect((await callTool(us.token, "search_sales_policy", args)).isError).toBe(true);
  });
});

describe("find_products", () => {
  it("finds a product by what it is for, with its exact name and price", async () => {
    const { structuredContent } = await callTool(us.token, "find_products", { need: "something for printing stickers" });
    expect(structuredContent.abstained).toBe(false);
    expect(structuredContent.products).toEqual([
      { name: "Label Printer", category: "Things", description: "Prints shipping labels and barcodes.", listPrice: 9.5, similarity: expect.any(Number), codeMatch: false },
    ]);
  });

  it("abstains when the catalog has nothing for the need", async () => {
    const result = await callTool(us.token, "find_products", { need: "something for keeping vaccines cold" });
    expect(result.structuredContent).toMatchObject({ abstained: true, products: [] });
    expect(result.structuredContent.message).toContain("nothing for it");
  });

  it("never returns another company's product, and skips products without a description", async () => {
    const need = { need: "tea for thirsty people" };
    expect((await callTool(them.token, "find_products", need)).structuredContent.products[0].name).toBe("LEAK Kettle");
    expect((await callTool(us.token, "find_products", need)).structuredContent).toMatchObject({ abstained: true, products: [] });
    expect((await callTool(us.token, "find_products", { need: "mystery box" })).structuredContent.products).toEqual([]);
  });
});

describe("product codes", () => {
  it("knows a code from an amount or a plain word", () => {
    expect(codesIn("Price of TLP-4471, SKU-4471-B or tlp-4471? And abc123.")).toEqual(["tlp-4471", "sku-4471-b", "abc123"]);
    expect(codesIn("a 24-pack, 2kg of A4 paper, first-time buyers, 15% off")).toEqual([]);
  });

  it("finds a product by its exact code, even far below the threshold", async () => {
    const shop = await createTestUser("member", newOrg("codes"));
    await addProducts(shop.orgId, [["Bucket", "Holds things, code BKT-7001."], ["Big Bucket", "Holds more things, code BKT-7001-B."], ["Tea", "Tea."]]);
    const find = async (need: string) =>
      (await callTool(shop.token, "find_products", { need })).structuredContent.products.filter((p: { codeMatch: boolean }) => p.codeMatch).map((p: { name: string }) => p.name);
    const long = "please say whether anybody still sells our old favourite item called";
    const { structuredContent } = await callTool(shop.token, "find_products", { need: `${long} bkt-7001` });
    expect(structuredContent.products[0]).toMatchObject({ name: "Bucket", codeMatch: true });
    expect(structuredContent.products[0].similarity).toBeLessThan(TEST_EMBEDDER.threshold);
    expect(await find("BKT-7001-B")).toEqual(["Big Bucket"]);
    expect(await find("BKT-700")).toEqual([]); // part of a code isn't the code
    // Another company asks for the same code.
    expect((await callTool(us.token, "find_products", { need: `${long} BKT-7001` })).structuredContent).toMatchObject({ abstained: true, products: [] });
  });
});

describe("the threshold", () => {
  it("keeps a match exactly on it, and drops one just below it or without a real number", () => {
    const matches = [0.9, 0.5, 0.4999, Number.NaN].map((similarity) => ({ similarity }));
    expect(closeEnough(matches, 0.5)).toEqual([{ similarity: 0.9 }, { similarity: 0.5 }]);
  });
});
