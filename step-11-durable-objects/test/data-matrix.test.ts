import type { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { addCompany, askBeforeAndAfter, checkAnswers, checkCreateOrder, checkSubmitDraft, TOOL_CASES, type TwoCompanies } from "./two-companies";
import { asWorker, listTools } from "./helpers";

// The data matrix (book lesson 19.12): act as one company and try to reach
// another company's rows through every table and every tool. Everything runs as
// the Worker's own role, with row-level security on.

const US = `org_matrix_us_${crypto.randomUUID().slice(0, 8)}`;
const THEM = `org_matrix_them_${crypto.randomUUID().slice(0, 8)}`;
/** A company with no rows, so a copied row can't clash with an existing key. */
const NEW = `org_matrix_new_${crypto.randomUUID().slice(0, 8)}`;

const SALES = ["sales.customers", "sales.categories", "sales.products", "sales.orders", "sales.order_items"];
/** Not in SALES, because the connector has fewer rights on these (migrations 0010 and 0012). */
const DOCUMENTS = "sales.policy_documents";
const PLAYBOOKS = "sales.company_playbooks";
const PASSAGES = "sales.policy_passages";
const STAGING = ["staging.flat_sales", "staging.order_lines_1nf", "staging.orders_2nf", "staging.order_lines_2nf"];

/** Runs fn as the Worker's role in a transaction for `orgId` (null: no company set), then rolls back. */
function as<T>(orgId: string | null, fn: (c: Client) => Promise<T>): Promise<T> {
  return asWorker(async (c) => {
    await c.query("BEGIN");
    try {
      if (orgId !== null) await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await fn(c);
    } finally {
      await c.query("ROLLBACK");
    }
  });
}

const count = async (c: Client, table: string, where = "true", params: unknown[] = []): Promise<number> =>
  (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params)).rows[0]!.n;

/** Copies one of our rows, with only the company changed. */
const copyRowTo = (table: string) =>
  `INSERT INTO ${table}
   SELECT (jsonb_populate_record(NULL::${table}, to_jsonb(t) || jsonb_build_object('org_id', $1::text))).*
   FROM (SELECT * FROM ${table} LIMIT 1) t`;

describe("data matrix: every table", () => {
  beforeAll(async () => {
    await addCompany(US, "ours");
    await addCompany(THEM, "theirs");
  }, 60_000);

  it.each([...SALES, PLAYBOOKS, DOCUMENTS, PASSAGES, ...STAGING])("%s shows a company only its own rows", async (table) => {
    await as(US, async (c) => {
      // No WHERE on purpose: the database itself must do the filtering.
      expect(await count(c, table), "our own rows").toBeGreaterThan(0);
      expect(await count(c, table, "org_id <> $1", [US]), "other companies' rows").toBe(0);
      expect(await count(c, table, "org_id = $1", [THEM]), "their rows, asked for by id").toBe(0);
    });
  });

  it.each([...SALES, PLAYBOOKS, DOCUMENTS, PASSAGES, ...STAGING])("%s shows nothing when no company is set", async (table) => {
    await as(null, async (c) => expect(await count(c, table)).toBe(0));
    await as("", async (c) => expect(await count(c, table)).toBe(0));
  });

  it.each([...SALES, PLAYBOOKS, DOCUMENTS, PASSAGES])("%s refuses a new row for another company", async (table) => {
    await as(US, (c) => expect(c.query(copyRowTo(table), [NEW])).rejects.toThrow(/row-level security/));
  });

  it.each([...SALES, PLAYBOOKS, DOCUMENTS])("%s can't move a row to another company", async (table) => {
    await as(US, (c) => expect(c.query(`UPDATE ${table} SET org_id = $1`, [NEW])).rejects.toThrow(/row-level security/));
  });

  it.each(SALES)("%s can't change or delete another company's rows", async (table) => {
    await as(US, async (c) => {
      expect((await c.query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [THEM])).rowCount).toBe(0);
      expect((await c.query(`DELETE FROM ${table} WHERE org_id = $1`, [THEM])).rowCount).toBe(0);
    });
  });

  it("policies: another company's can't be changed or deleted, passages are never edited and documents never deleted", async () => {
    await as(US, async (c) => {
      expect((await c.query(`UPDATE ${DOCUMENTS} SET title = 'Stolen' WHERE org_id = $1`, [THEM])).rowCount).toBe(0);
      expect((await c.query(`DELETE FROM ${PASSAGES} WHERE org_id = $1`, [THEM])).rowCount).toBe(0);
    });
    await as(US, (c) => expect(c.query(`UPDATE ${PASSAGES} SET content = 'X'`)).rejects.toThrow(/permission denied/));
    await as(US, (c) => expect(c.query(`DELETE FROM ${DOCUMENTS}`)).rejects.toThrow(/permission denied/));
  });

  it.each(STAGING)("%s can't be written at all", async (table) => {
    await as(US, (c) => expect(c.query(copyRowTo(table), [NEW])).rejects.toThrow(/permission denied/));
  });

  it("refuses a write when no company is set", async () => {
    const insert = "INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'X', 'x@x.example', 'X')";
    await as(null, (c) => expect(c.query(insert, [US])).rejects.toThrow(/row-level security/));
  });

  it("doesn't carry the company over to the next transaction on the same connection", async () => {
    // What Hyperdrive does all day: one connection, one company after another.
    await asWorker(async (c) => {
      for (let i = 0; i < 10; i++) {
        for (const org of [US, THEM]) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
          const { rows } = await c.query("SELECT DISTINCT org_id FROM sales.orders");
          expect(rows).toEqual([{ org_id: org }]);
          await c.query("COMMIT");
          expect(await count(c, "sales.orders"), "after the transaction").toBe(0);
        }
      }
    });
  });
});

describe("data matrix: every tool", () => {
  let companies: TwoCompanies;
  beforeAll(async () => {
    companies = await askBeforeAndAfter();
  }, 90_000);

  it("has a case for every tool the server offers", async () => {
    const names = (await listTools(companies.us.token)).map((t) => t.name);
    expect(Object.keys(TOOL_CASES).sort()).toEqual(names.sort());
  });

  it.each(Object.keys(TOOL_CASES))("%s answers the same before and after another company arrives", (tool) => {
    checkAnswers(tool, companies);
  });

  it("create_order works only with our own data", () => checkCreateOrder(companies));

  it("submit_draft works only with our own data", () => checkSubmitDraft(companies));
});
