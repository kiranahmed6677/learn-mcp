import { describe, expect, it } from "vitest";
import { createTestUser, listTools } from "./helpers";

describe("tool list", () => {
  // The KV notes tools are gone in step 5; the read-only sales tools replace them.
  it("serves the sales tools and the admin tool, and marks the one that writes", async () => {
    const { token } = await createTestUser();
    const tools = await listTools(token);
    expect(tools.map((t) => t.name).sort()).toEqual([
      "answer_business_question",
      "compare_designs",
      "create_order",
      "describe_schema",
      "get_sales_summary",
      "list_company_members",
      "list_orders",
    ]);
    // Clients use these hints to decide when to ask the user first.
    for (const tool of tools) {
      if (tool.name === "create_order") {
        expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
      } else {
        expect(tool.annotations?.readOnlyHint, tool.name).toBe(true);
      }
    }
  });
});
