import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { DIMENSIONS } from "../src/embeddings/model";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder";
import { asEnterpriseOwner, asOwner, callTool, createTestUser, forgetWriteCalls, makeEnterprise, type TestUser } from "./helpers";

// An admin adds and replaces policy documents from the chat.

const newOrg = (name: string) => `org_${name}_${crypto.randomUUID().slice(0, 8)}`;
const OLD = "# Returns\n\n1. Opened items can't be returned.\n2. Send a photo of damaged goods.";
const NEW = "# Returns 2027\n\n1. Opened items can be returned within 3 days.";

const saved = (orgId: string, inDatabase = asOwner) =>
  inDatabase(
    async (c) =>
      (
        await c.query<{ document_id: string; title: string; line: number; content: string }>(
          `SELECT document_id, title, line, content FROM sales.policy_documents JOIN sales.policy_passages USING (org_id, document_id)
           WHERE org_id = $1 ORDER BY 1, 3`,
          [orgId],
        )
      ).rows,
  );
const add = (user: TestUser, text: string, document = "returns.md") => callTool(user.token, "add_policy_document", { document, text });
const ask = async (user: TestUser) => (await callTool(user.token, "search_sales_policy", { question: "Can opened items be returned?" })).structuredContent;

afterEach(() => vi.restoreAllMocks());

describe("add_policy_document", () => {
  let admin: TestUser;
  beforeAll(async () => {
    admin = await createTestUser("admin", newOrg("policy"));
  });
  // One admin makes all these calls, more than the write limit allows in a minute.
  afterEach(() => forgetWriteCalls(admin));

  it("adds a document that search can cite at once, then replaces all of it", async () => {
    expect((await ask(admin)).abstained).toBe(true);
    const first = await add(admin, OLD);
    expect(first.structuredContent, first.content[0]?.text).toEqual({ document: "returns.md", title: "Returns", rules: 2, replacedRules: 0 });
    expect((await ask(admin)).passages[0]).toMatchObject({ document: "returns.md", line: 3, text: "Opened items can't be returned." });

    const second = await add(admin, NEW);
    expect(second.structuredContent).toEqual({ document: "returns.md", title: "Returns 2027", rules: 1, replacedRules: 2 });
    expect(await saved(admin.orgId)).toEqual([{ document_id: "returns.md", title: "Returns 2027", line: 3, content: "Opened items can be returned within 3 days." }]);
    expect((await ask(admin)).passages.map((p: { text: string }) => p.text)).toEqual(["Opened items can be returned within 3 days."]);
  });

  it("changes nothing more when sent twice, and leaves the company's other documents alone", async () => {
    await add(admin, NEW);
    await add(admin, "# Discounts\n1. At most 15% off.", "discounts.md");
    const before = await saved(admin.orgId);
    await add(admin, NEW);
    expect(await saved(admin.orgId)).toEqual(before);
    expect(before.map((r) => r.document_id)).toEqual(["discounts.md", "returns.md"]);
  });

  it("refuses a member before any embedding is made", async () => {
    const member = await createTestUser("member", newOrg("policy_member"));
    const embed = vi.spyOn(TEST_EMBEDDER, "embed");
    const result = await add(member, OLD);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("Forbidden (403)");
    expect(embed).not.toHaveBeenCalled();
    expect(await saved(member.orgId)).toEqual([]);
  });

  it.each([
    ["no title", "1. A rule.", "Line 1 must be the title"],
    ["no rules", "# Returns\n\n", "has no rules"],
    ["a line that isn't a rule", "# Returns\n1. A rule\nthat goes on.", "line 3"],
    ["101 rules", `# R\n${"1. x\n".repeat(101)}`, "101 rules. The limit is 100"],
    ["a rule of 1,001 characters", `# R\n1. ${"x".repeat(1001)}`, "The limit is 1000"],
    ["more than 20,000 characters", `# R\n${" ".repeat(20_000)}`, "20000 characters or fewer"],
  ])("refuses a document with %s, says how to fix it, and keeps the old version", async (_what, text, message) => {
    await add(admin, NEW);
    const before = await saved(admin.orgId);
    const embed = vi.spyOn(TEST_EMBEDDER, "embed");
    const result = await add(admin, text);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(message);
    expect(embed).not.toHaveBeenCalled();
    expect(await saved(admin.orgId)).toEqual(before);
  });

  it("takes a document exactly at the limits", async () => {
    const result = await add(admin, `# Long\n1. ${"y".repeat(1000)}\n${"1. x\n".repeat(99)}`, "long.md");
    expect(result.structuredContent, result.content[0]?.text).toMatchObject({ rules: 100 });
    await asOwner((c) => c.query("DELETE FROM sales.policy_documents WHERE org_id = $1 AND document_id = 'long.md'", [admin.orgId]));
  });

  it.each(["Returns.md", "returns", "../returns.md", "a b.md", ".md", "returns.md\nx"])("refuses the name %j", async (document) => {
    expect((await add(admin, OLD, document)).isError).toBe(true);
  });

  it("keeps the old version when the model fails, and logs no policy text", async () => {
    await add(admin, NEW);
    const before = await saved(admin.orgId);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(TEST_EMBEDDER, "embed").mockRejectedValue(new Error("upstream said: secret rule"));
    const result = await add(admin, "# Returns\n1. A secret rule.");
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("nothing was saved");
    expect(JSON.stringify([result, log.mock.calls])).not.toContain("secret");
    expect(JSON.stringify(log.mock.calls)).toContain(admin.orgId);
    expect(await saved(admin.orgId)).toEqual(before);
  });

  it("keeps the old version, title too, when the last write fails", async () => {
    await add(admin, NEW);
    const before = await saved(admin.orgId);
    vi.spyOn(console, "error").mockImplementation(() => {});
    // By now the title is updated and the old rules are deleted, inside the transaction.
    const query = Client.prototype.query as (...args: unknown[]) => unknown;
    let deleted = false;
    vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      if (String(args[0]).startsWith("DELETE FROM sales.policy_passages")) deleted = true;
      if (String(args[0]).includes("INSERT INTO sales.policy_passages")) return query.call(this, "SELECT 1 / 0");
      return query.apply(this, args);
    } as never);
    const result = await add(admin, OLD);
    vi.restoreAllMocks();
    expect(deleted).toBe(true);
    expect(result.isError).toBe(true);
    expect(await saved(admin.orgId)).toEqual(before);
  });

  it("two admins replacing it at the same moment leave one whole version", async () => {
    const version = (name: string) => `# ${name}\n${Array.from({ length: 20 }, (_, i) => `${i + 1}. Rule ${i + 1} of ${name}.`).join("\n")}`;
    const results = await Promise.all(["Red", "Blue", "Green"].map((name) => add(admin, version(name), "race.md")));
    for (const r of results) expect(r.isError, r.content[0]?.text).toBeFalsy();
    const rows = (await saved(admin.orgId)).filter((r) => r.document_id === "race.md");
    expect(rows).toHaveLength(20);
    expect(rows.every((r) => r.content.endsWith(`of ${rows[0]!.title}.`))).toBe(true);
  });

  it("saves an enterprise company's document in its own database only", async () => {
    const enterprise = await createTestUser("admin", newOrg("policy_ent"));
    await makeEnterprise(enterprise.orgId);
    expect((await add(enterprise, OLD)).isError).toBeFalsy();
    expect(await saved(enterprise.orgId, asEnterpriseOwner)).toHaveLength(2);
    expect(await saved(enterprise.orgId)).toEqual([]);
  });

  it("saves embeddings of the right size, with the model's name", async () => {
    await add(admin, NEW);
    const { rows } = await asOwner((c) =>
      c.query("SELECT DISTINCT vector_dims(embedding) AS size, embedding_model AS model FROM sales.policy_passages WHERE org_id = $1", [admin.orgId]),
    );
    expect(rows).toEqual([{ size: DIMENSIONS, model: TEST_EMBEDDER.model }]);
  });
});
