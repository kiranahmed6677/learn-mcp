import { describe, expect, it } from "vitest";
import questions from "../evals/screen-choice.json";
import { createTestUser, listTools } from "./helpers";

describe("tool list", () => {
  // The KV notes tools are gone in step 5; the read-only sales tools replace them.
  it("serves the sales, settings and member tools, and marks the ones that write", async () => {
    const { token } = await createTestUser();
    const tools = await listTools(token);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_playbook",
      "get_company_settings",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "remove_member",
      "search_sales_policy",
      "show_order_form",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "view_draft",
    ]);
    // Clients use these hints to decide when to ask the user first.
    for (const tool of tools) {
      const writes: Record<string, { destructiveHint: boolean; idempotentHint: boolean }> = {
        add_policy_document: { destructiveHint: true, idempotentHint: true },
        add_to_draft: { destructiveHint: true, idempotentHint: true },
        clear_draft: { destructiveHint: true, idempotentHint: true },
        create_order: { destructiveHint: false, idempotentHint: false },
        invite_member: { destructiveHint: false, idempotentHint: true },
        remove_member: { destructiveHint: true, idempotentHint: true },
        submit_draft: { destructiveHint: false, idempotentHint: true },
        update_company_playbook: { destructiveHint: true, idempotentHint: true },
        update_company_settings: { destructiveHint: true, idempotentHint: true },
      };
      const expected = writes[tool.name];
      expect(tool.annotations, tool.name).toMatchObject(expected ? { readOnlyHint: false, ...expected } : { readOnlyHint: true });
    }
  });

  // The model reads only the descriptions, so a tool named there must exist.
  it("mentions only real tools in descriptions, and sends no order to two of them", async () => {
    const { token } = await createTestUser();
    const tools = await listTools(token);
    const names = tools.map((t) => t.name);
    const text = (name: string) => tools.find((t) => t.name === name)!.description!;
    for (const { name, description } of tools) {
      const mentioned = description!.match(/\b(?:add|answer|clear|compare|create|describe|find|get|invite|list|remove|search|show|submit|update|view)_[a-z_]+/g) ?? [];
      for (const other of mentioned) expect(names, `${name} mentions ${other}`).toContain(other);
    }
    expect(text("show_order_form")).toContain("don't call create_order");
    expect(text("create_order")).toContain("use show_order_form instead");
    expect(text("create_order")).toContain("For a draft, use submit_draft");
    expect(text("submit_draft")).toContain("Don't use create_order");
    expect(JSON.stringify(tools.find((t) => t.name === "add_to_draft"))).toContain("new total");
  });

  // An app without skills sees only the tools, so a rule for every call can't live in a skill alone.
  it("says in the tools what must hold on every call, and leaves whole jobs to the skills", async () => {
    const { token } = await createTestUser();
    const tools = await listTools(token);
    const all = (name: string) => JSON.stringify(tools.find((t) => t.name === name));
    expect(all("get_sales_summary")).toContain("A month with no orders is left out");
    expect(all("get_sales_summary")).toContain("don't repeat its numbers");
    expect(all("get_sales_summary")).not.toContain("report");
    expect(all("get_company_settings")).toContain("don't guess");
    expect(all("list_orders")).toContain("never page through orders and add them up");
    expect(all("get_company_playbook")).toContain("never say that an action is approved");
    expect(all("update_company_playbook")).toContain("a list replaces the whole old list");
  });

  it("has three or more test questions for each screen, and some that need none", async () => {
    const { token } = await createTestUser();
    const tools = await listTools(token);
    const perScreen: Record<string, number> = {};
    for (const { ask, tool, screen } of questions) {
      const uri = tools.find((t) => t.name === tool)?._meta?.ui?.resourceUri;
      expect(uri?.split("/")[3] ?? "none", ask).toBe(screen);
      perScreen[screen] = (perScreen[screen] ?? 0) + 1;
    }
    for (const screen of ["orders-table", "sales-chart", "order-form", "none"]) expect(perScreen[screen], screen).toBeGreaterThanOrEqual(3);
  });
});
