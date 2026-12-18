import { describe, expect, it } from "vitest";
import { callTool, createTestUser } from "./helpers";

// The per-company checks for the sales tools are added with those tools.

describe("list_company_members is admin-only", () => {
  it("refuses a member with a 403-style error", async () => {
    const { token } = await createTestUser("member");
    const result = await callTool(token, "list_company_members");
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Forbidden (403)");
  });

  it("lists only the admin's own company", async () => {
    const admin = await createTestUser("admin");
    const member = await createTestUser("member", admin.orgId);
    const outsider = await createTestUser("admin"); // another company
    const result = await callTool(admin.token, "list_company_members");
    expect(result.isError).toBeFalsy();
    const ids = result.structuredContent.members.map((m: { userId: string }) => m.userId);
    expect(ids).toEqual(expect.arrayContaining([admin.userId, member.userId]));
    expect(ids).not.toContain(outsider.userId);
  });
});
