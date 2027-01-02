import { env } from "cloudflare:workers";
import { expect } from "vitest";
import { QUESTION_NAMES } from "../src/sales/questions";
import { encodeCursor } from "../src/sales/orders";
import { TEST_EMBEDDER } from "../src/embeddings/test-embedder";
import { tenantObjectName } from "../src/tenant/names";
import { asOwner, callTool, createTestUser, type TestUser } from "./helpers";

// Two companies for the isolation tests, and one case list for every tool.
//
// The second company is built to show up in any query that forgets its company
// filter: the same order ids, the same names under swapped ids, far higher
// prices, a much higher order number, and the word LEAK wherever it fits.

export async function addCompany(orgId: string, kind: "ours" | "theirs", inDatabase: typeof asOwner = asOwner): Promise<void> {
  const theirs = kind === "theirs";
  // [id of Tea and North Mart, id of Rice and South Mart]
  const [first, second] = theirs ? [2, 1] : [1, 2];
  const rule = theirs ? "LEAK: returns within 99 days." : "Returns within 14 days.";
  const tea = theirs ? "LEAK leaves for tea." : "Leaves for tea.";
  const [ruleEmbedding, teaEmbedding] = (await TEST_EMBEDDER.embed([rule, tea])).map((e) => JSON.stringify(e));
  await inDatabase(async (c) => {
    await c.query("INSERT INTO sales.categories (org_id, category_id, name) VALUES ($1, $2, 'Drinks'), ($1, $3, 'Dry goods')", [orgId, first, second]);
    await c.query(
      `INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) VALUES
         ($1, $2, $2, 'Tea', $4), ($1, $3, $3, 'Rice', $5)`,
      [orgId, first, second, theirs ? 7000 : 3, theirs ? 8000 : 20],
    );
    await c.query(
      "UPDATE sales.products SET description = $2, description_embedding = $3::vector, description_model = $4 WHERE org_id = $1 AND name = 'Tea'",
      [orgId, tea, teaEmbedding, TEST_EMBEDDER.model],
    );
    await c.query(
      `INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES
         ($1, $2, 'North Mart', 'north@mart.example', $4), ($1, $3, 'South Mart', 'south@mart.example', $5)`,
      [orgId, first, second, theirs ? "LEAK Town" : "Gilgit", theirs ? "LEAK City" : "Karachi"],
    );
    await c.query(
      `INSERT INTO sales.orders (org_id, order_id, customer_id, order_date) VALUES
         ($1, 'SO-1001', $2, '2026-01-10'), ($1, $4, $3, '2026-02-11')`,
      [orgId, first, second, theirs ? "SO-9000" : "SO-1002"],
    );
    await c.query(
      `INSERT INTO sales.order_items (org_id, order_id, line_no, product_id, quantity, unit_price)
       SELECT $1, o.order_id, p.product_id, p.product_id, 2, p.list_price
       FROM sales.orders o JOIN sales.products p ON p.org_id = $1 WHERE o.org_id = $1`,
      [orgId],
    );
    if (theirs) {
      await c.query("INSERT INTO sales.products (org_id, product_id, category_id, name, list_price) VALUES ($1, 3, 1, 'LEAK Gold', 9000)", [orgId]);
      await c.query("INSERT INTO sales.customers (org_id, customer_id, name, email, city) VALUES ($1, 3, 'LEAK Mart', 'leak@mart.example', 'LEAK City')", [orgId]);
    }
    await c.query("INSERT INTO sales.company_settings (org_id, currency, sales_threshold) VALUES ($1, $2, $3)", [orgId, theirs ? "EUR" : "PKR", theirs ? 9000 : 100]);
    await c.query("INSERT INTO sales.company_playbooks (org_id, monthly_sales_target, product_terms, sign_off_steps) VALUES ($1, $2, $3, $4)", [
      orgId,
      theirs ? 90_000 : 500,
      JSON.stringify([{ product: "Tea", term: theirs ? "LEAK: sold loose." : "Sold in full boxes." }]),
      JSON.stringify([theirs ? "LEAK: nobody signs." : "A manager agrees to orders above 500."]),
    ]);
    // Both companies have a document of the same name, with a rule on the same line.
    await c.query("INSERT INTO sales.policy_documents (org_id, document_id, title) VALUES ($1, 'returns.md', $2)", [orgId, theirs ? "LEAK Returns" : "Returns"]);
    await c.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding, embedding_model)
       VALUES ($1, 'returns.md', 3, $2, $3::vector, $4)`,
      [orgId, rule, ruleEmbedding, TEST_EMBEDDER.model],
    );
    // The spreadsheet and its 1NF and 2NF steps, from the same orders.
    const lines = `
      FROM sales.order_items i
      JOIN sales.orders o ON o.org_id = $1 AND o.order_id = i.order_id
      JOIN sales.customers cu ON cu.org_id = $1 AND cu.customer_id = o.customer_id
      JOIN sales.products p ON p.org_id = $1 AND p.product_id = i.product_id
      JOIN sales.categories ca ON ca.org_id = $1 AND ca.category_id = p.category_id
      WHERE i.org_id = $1`;
    const customer = "cu.name, cu.email, cu.city";
    await c.query(`INSERT INTO staging.flat_sales SELECT $1, o.order_id, i.line_no, o.order_date, ${customer}, p.name, ca.name, i.unit_price::text, i.quantity::text ${lines}`, [orgId]);
    await c.query(`INSERT INTO staging.order_lines_1nf SELECT $1, o.order_id, i.line_no, o.order_date, ${customer}, p.name, ca.name, i.unit_price, i.quantity ${lines}`, [orgId]);
    await c.query(`INSERT INTO staging.orders_2nf SELECT DISTINCT $1, o.order_id, o.order_date, ${customer} ${lines}`, [orgId]);
    await c.query(`INSERT INTO staging.order_lines_2nf SELECT $1, o.order_id, i.line_no, p.name, ca.name, i.unit_price, i.quantity ${lines}`, [orgId]);
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool's output has its own shape
type Output = any;
interface ToolCase {
  args: Record<string, unknown>;
  /** How many of the company's own rows the answer holds. Must be above zero. */
  found: (output: Output) => number;
}

/** Every tool, with calls that together run each of its queries. A new tool must be added here. */
export const TOOL_CASES: Record<string, ToolCase[]> = {
  answer_business_question: QUESTION_NAMES.map((question) => ({
    args: { question, limit: 50 },
    found: (o) => (question === "average_order_value" ? o.rows[0].orders : o.rows.length),
  })),
  compare_designs: ["monthly_revenue", "revenue_by_category", "top_products", "customer_cities"].map((question) => ({
    args: { question },
    // Both designs must know the row, so both queries are checked.
    found: (o) => o.rows.filter((r: { flat: unknown; normalized: unknown }) => r.flat !== null && r.normalized !== null).length,
  })),
  describe_schema: [
    { args: { design: "all" }, found: (o) => Math.min(...o.tables.map((t: { rowsForYourCompany: number }) => t.rowsForYourCompany)) },
  ],
  find_products: [{ args: { need: "leaves for tea" }, found: (o) => o.products.length }],
  get_company_playbook: [{ args: {}, found: (o) => (o.currency === "PKR" && o.monthlySalesTarget === 500 ? Math.min(o.productTerms.length, o.signOffSteps.length) : 0) }],
  get_company_settings: [{ args: {}, found: (o) => (o.currency === "PKR" && o.salesThreshold === 100 ? 1 : 0) }],
  get_sales_summary: ["month", "product", "customer"].map((groupBy) => ({
    args: { groupBy, limit: 24 },
    found: (o) => Math.min(o.rows.length, o.totals.orders),
  })),
  list_company_members: [{ args: {}, found: (o) => o.members.length }],
  list_orders: [
    { args: {}, found: (o) => o.orders.length },
    { args: { customer: "north" }, found: (o) => o.orders.length },
    { args: { product: "tea" }, found: (o) => o.orders.length },
    { args: { cursor: encodeCursor({ orderDate: "2026-02-11", orderId: "SO-1002" }, {}) }, found: (o) => o.orders.length },
  ],
  list_my_companies: [{ args: {}, found: (o) => o.companies.length }],
  search_sales_policy: [{ args: { question: "How many days for returns?" }, found: (o) => o.passages.length }],
  show_order_form: [
    { args: {}, found: (o) => Math.min(o.products.length, o.customers.length) },
    { args: { customer: "south@mart.example", items: [{ product: "Tea", quantity: 2 }] }, found: (o) => Math.min(o.products.length, o.customers.length) },
  ],
  // These write, so they have their own tests: checkCreateOrder and checkSubmitDraft
  // below, and draft-order.test.ts, settings.test.ts, playbook.test.ts, members.test.ts and add-policy.test.ts.
  add_policy_document: [],
  add_to_draft: [],
  clear_draft: [],
  create_order: [],
  invite_member: [],
  remove_member: [],
  submit_draft: [],
  update_company_playbook: [],
  update_company_settings: [],
  // Reads only the user's own draft, never a row (test/draft-order.test.ts and the attack suite).
  view_draft: [],
};

export interface Answer {
  tool: string;
  args: Record<string, unknown>;
  found: number;
  output: Output;
}

export async function runAll(token: string): Promise<Answer[]> {
  // Empty the settings cache, so every run really asks the database.
  for (const { name } of (await env.TENANT_CACHE.list()).keys) await env.TENANT_CACHE.delete(name);
  const cases = Object.entries(TOOL_CASES).flatMap(([tool, list]) => list.map((one) => ({ tool, ...one })));
  const answers: Answer[] = [];
  // A few at a time, so the tests don't use up the branch's connections.
  for (let i = 0; i < cases.length; i += 6) {
    answers.push(
      ...(await Promise.all(
        cases.slice(i, i + 6).map(async ({ tool, args, found }) => {
          const result = await callTool(token, tool, args);
          if (result.isError) throw new Error(`${tool} ${JSON.stringify(args)}: ${result.content[0]?.text}`);
          return { tool, args, found: found(result.structuredContent), output: result.structuredContent };
        }),
      )),
    );
  }
  return answers;
}

export interface TwoCompanies {
  us: TestUser;
  them: TestUser;
  before: Answer[];
  after: Answer[];
}

/** Asks every tool as our company, then adds the other company, and asks again. */
export async function askBeforeAndAfter(): Promise<TwoCompanies> {
  const us = await createTestUser("admin", `org_us_${crypto.randomUUID().slice(0, 8)}`);
  await addCompany(us.orgId, "ours");
  const before = await runAll(us.token);
  const them = await createTestUser("admin", `org_them_${crypto.randomUUID().slice(0, 8)}`);
  await addCompany(them.orgId, "theirs");
  const after = await runAll(us.token);
  return { us, them, before, after };
}

/** The other company's arrival must not change a single answer, and we must still see our own rows. */
export function checkAnswers(tool: string, { before, after }: TwoCompanies): void {
  before.forEach((answer, i) => {
    if (answer.tool !== tool) return;
    const label = `${tool} ${JSON.stringify(answer.args)}`;
    expect(answer.found, `${label} finds our own rows`).toBeGreaterThan(0);
    expect(after[i]!.output, `${label} is the same after another company arrives`).toEqual(answer.output);
    expect(JSON.stringify(after[i]!.output), label).not.toContain("LEAK");
  });
}

/** add_policy_document replaces our document of that name, never the other company's. */
export async function checkAddPolicy({ us, them }: TwoCompanies): Promise<void> {
  const theirRows = () =>
    asOwner(async (c) => (await c.query("SELECT d.title, d.updated_at, p.line, p.content FROM sales.policy_documents d JOIN sales.policy_passages p USING (org_id, document_id) WHERE org_id = $1", [them.orgId])).rows);
  const rowsBefore = await theirRows();
  expect(rowsBefore).toHaveLength(1);
  const saved = await callTool(us.token, "add_policy_document", { document: "returns.md", text: "# Returns\n1. Returns within 21 days.\n2. No opened items." });
  // One old rule removed: ours. Two would mean theirs went too.
  expect(saved.structuredContent, saved.content[0]?.text).toEqual({ document: "returns.md", title: "Returns", rules: 2, replacedRules: 1 });
  expect(await theirRows()).toEqual(rowsBefore);
}

/** submit_draft looks an order up by its draft's ID. It must be our own order, even if the other company has one with the same ID. */
export async function checkSubmitDraft({ us, them }: TwoCompanies): Promise<void> {
  await callTool(us.token, "add_to_draft", { customer: "North Mart", items: [{ product: "Tea", quantity: 1 }] });
  const { id } = (await env.USER_STATE.getByName(tenantObjectName(us)).readDraft())!;
  await asOwner((c) => c.query("UPDATE sales.orders SET draft_id = $2 WHERE org_id = $1 AND order_id = 'SO-9000'", [them.orgId, id]));

  const submitted = await callTool(us.token, "submit_draft");
  expect(submitted.isError, submitted.content[0]?.text).toBeFalsy();
  expect(submitted.structuredContent).toMatchObject({ customer: "North Mart", total: 3, alreadySaved: false });
  expect(submitted.structuredContent.orderId).not.toBe("SO-9000");
}

/** create_order uses only our customers, products, prices and order numbers, and leaves the other company alone. */
export async function checkCreateOrder({ us, them }: TwoCompanies): Promise<void> {
  const theirRows = () =>
    asOwner(async (c) => (await c.query("SELECT order_id, customer_id FROM sales.orders WHERE org_id = $1 ORDER BY 1", [them.orgId])).rows);
  const rowsBefore = await theirRows();

  const created = await callTool(us.token, "create_order", {
    customer: "North Mart",
    items: [{ product: "Tea", quantity: 2 }, { product: "Rice", quantity: 1 }],
    orderDate: "2026-03-12",
  });
  expect(created.isError, created.content[0]?.text).toBeFalsy();
  // Their numbers go up to SO-9000 and their tea costs 7000.
  expect(created.structuredContent).toMatchObject({ orderId: "SO-1003", total: 26 });
  expect(await theirRows()).toEqual(rowsBefore);

  const order = { items: [{ product: "Tea", quantity: 1 }] };
  const theirCustomer = await callTool(us.token, "create_order", { ...order, customer: "LEAK Mart" });
  const noCustomer = await callTool(us.token, "create_order", { ...order, customer: "Nobody" });
  expect(theirCustomer.isError).toBe(true);
  expect(theirCustomer.content[0]!.text.replace("LEAK Mart", "X")).toBe(noCustomer.content[0]!.text.replace("Nobody", "X"));

  const theirProduct = await callTool(us.token, "create_order", { customer: "North Mart", items: [{ product: "LEAK Gold", quantity: 1 }] });
  const noProduct = await callTool(us.token, "create_order", { customer: "North Mart", items: [{ product: "Nothing", quantity: 1 }] });
  expect(theirProduct.isError).toBe(true);
  expect(theirProduct.content[0]!.text.replace("LEAK Gold", "X")).toBe(noProduct.content[0]!.text.replace("Nothing", "X"));
}
