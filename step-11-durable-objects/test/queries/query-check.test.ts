import { beforeAll, describe, expect, it } from "vitest";
import { asWorker, listTools, rpc } from "../helpers";
import { askBeforeAndAfter, checkAddPolicy, checkAnswers, checkCreateOrder, checkSubmitDraft, TOOL_CASES, type TwoCompanies } from "../two-companies";

// The check of the queries themselves. Row-level security would hide a query
// that forgot "org_id = $1", so the data matrix can't notice it. Here the whole
// Worker connects as the owner, a role that skips row-level security (see the
// "queries" project in vitest.config.ts). Only the queries' own company filters
// are left, so a missing one changes an answer and fails.

describe("query check: every tool, with row-level security skipped", () => {
  let companies: TwoCompanies;
  beforeAll(async () => {
    companies = await askBeforeAndAfter();
  }, 90_000);

  it("really runs with row-level security skipped", async () => {
    // Without this, a change to the test setup could make this file prove nothing.
    await asWorker(async (c) => {
      const { rows } = await c.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user");
      expect(rows).toEqual([{ rolbypassrls: true }]);
      const all = await c.query<{ n: number }>("SELECT count(DISTINCT org_id)::int AS n FROM sales.orders");
      expect(all.rows[0]!.n).toBeGreaterThanOrEqual(2);
    });
  });

  it("the company-playbook skill filters on the company itself", async () => {
    const { text } = await rpc(companies.us.token, "resources/read", { uri: "skill://company-playbook/SKILL.md" });
    expect(text).toContain("Sold in full boxes.");
    expect(text).not.toContain("LEAK");
  });

  it("has a case for every tool the server offers", async () => {
    const names = (await listTools(companies.us.token)).map((t) => t.name);
    expect(Object.keys(TOOL_CASES).sort()).toEqual(names.sort());
  });

  it.each(Object.keys(TOOL_CASES))("%s filters on the company in its own queries", (tool) => {
    checkAnswers(tool, companies);
  });

  it("create_order filters on the company in its own queries", () => checkCreateOrder(companies));

  it("submit_draft filters on the company in its own queries", () => checkSubmitDraft(companies));

  it("add_policy_document filters on the company in its own queries", () => checkAddPolicy(companies));
});
