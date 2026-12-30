import { describe, expect, it } from "vitest";
import { createTestUser, listTools } from "./helpers";

describe("tool list", () => {
  // The KV notes tools are gone in step 5; the read-only sales tools replace them.
  it("serves the sales, settings and member tools, and marks the ones that write", async () => {
    const { token } = await createTestUser();
    const tools = await listTools(token);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_settings",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "remove_member",
      "search_sales_policy",
      "show_order_form",
      "update_company_settings",
    ]);
    // Clients use these hints to decide when to ask the user first.
    for (const tool of tools) {
      const writes: Record<string, { destructiveHint: boolean; idempotentHint: boolean }> = {
        add_policy_document: { destructiveHint: true, idempotentHint: true },
        create_order: { destructiveHint: false, idempotentHint: false },
        invite_member: { destructiveHint: false, idempotentHint: true },
        remove_member: { destructiveHint: true, idempotentHint: true },
        update_company_settings: { destructiveHint: true, idempotentHint: true },
      };
      const expected = writes[tool.name];
      expect(tool.annotations, tool.name).toMatchObject(expected ? { readOnlyHint: false, ...expected } : { readOnlyHint: true });
    }
  });
});
