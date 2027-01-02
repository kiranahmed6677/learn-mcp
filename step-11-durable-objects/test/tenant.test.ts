import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireTenant, type TenantContext } from "../src/tenant/context";
import { asOwner, callTool, createTestUser, listTools, makeEnterprise, MCP_URL, mintToken, type TestUser } from "./helpers";
import { TOOL_CASES } from "./two-companies";

// The tenant context (src/tenant/context.ts), tried from outside through /mcp
// with real tokens. Each token stays the same while the database changes.

const WRITE_ARGS: Record<string, Record<string, unknown>> = {
  add_policy_document: { document: "attack.md", text: "# Attack\n1. A rule." },
  add_to_draft: { customer: "Nobody" },
  clear_draft: {},
  create_order: { customer: "Nobody", items: [{ product: "Nothing", quantity: 1 }] },
  invite_member: { email: "nobody@mart.example" },
  remove_member: { email: "nobody@mart.example" },
  submit_draft: {},
  update_company_playbook: { monthlySalesTarget: 1000 },
  update_company_settings: { currency: "PKR" },
  view_draft: {},
};
/** These use only the sign-in data in D1, so the tenant router plays no part. */
const D1_TOOLS = ["invite_member", "list_company_members", "list_my_companies", "remove_member"];
/** These use only the user's Durable Object. submit_draft isn't here: it writes to the company's database. */
const DRAFT_TOOLS = ["add_to_draft", "clear_draft", "view_draft"];
/** Every tool with input it accepts, so only the thing under test can refuse the call. */
const VALID_CALLS = Object.entries(TOOL_CASES).map(
  ([tool, cases]) => [tool, WRITE_ARGS[tool] ?? cases[0]!.args] as const,
);

const removeFrom = (user: TestUser, orgId: string) =>
  env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(user.userId, orgId).run();

describe("a removed member's token", () => {
  it("is refused by every tool on the next call", async () => {
    const user = await createTestUser("admin");
    expect((await callTool(user.token, "list_company_members")).isError).toBeFalsy();

    await removeFrom(user, user.orgId);
    for (const [tool, args] of VALID_CALLS) {
      await expect(callTool(user.token, tool, args), tool).rejects.toThrow(/HTTP 403 .*no longer a member/);
    }
  });

  it("doesn't move to another company the user is still in", async () => {
    const user = await createTestUser("admin"); // company A
    const other = await createTestUser("admin"); // company B
    await env.AUTH_DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'admin', ?)`,
    ).bind(crypto.randomUUID(), other.orgId, user.userId, new Date().toISOString()).run();

    await removeFrom(user, user.orgId);
    await expect(callTool(user.token, "list_company_members")).rejects.toThrow(/HTTP 403/);
    // Their token for company B keeps working, and shows company B.
    const tokenB = await mintToken({ sub: user.userId, org_id: other.orgId });
    const members = (await callTool(tokenB, "list_company_members")).structuredContent.members.map((m: { userId: string }) => m.userId);
    expect(members.sort()).toEqual([user.userId, other.userId].sort());
  });

  it("can't be replaced by a token for a company the user was never in", async () => {
    const user = await createTestUser("admin");
    const other = await createTestUser("admin");
    const token = await mintToken({ sub: user.userId, org_id: other.orgId });
    await expect(callTool(token, "list_orders")).rejects.toThrow(/HTTP 403/);
  });
});

describe("a demoted admin's token", () => {
  it("loses the admin tool on the next call, and keeps the member tools", async () => {
    const user = await createTestUser("admin");
    expect((await callTool(user.token, "list_company_members")).isError).toBeFalsy();

    await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`).bind(user.userId).run();
    const refused = await callTool(user.token, "list_company_members");
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("Forbidden (403)");
    expect(refused.structuredContent).toBeUndefined();
    expect((await callTool(user.token, "list_orders")).isError).toBeFalsy();
  });

  it("can't claim a role in the token", async () => {
    const user = await createTestUser("member");
    const token = await mintToken({ sub: user.userId, org_id: user.orgId, role: "admin" });
    expect((await callTool(token, "list_company_members")).content[0]!.text).toContain("Forbidden (403)");
  });
});

describe("tool input can't choose a company or user", () => {
  it.each(VALID_CALLS)("%s refuses an argument that names another company", async (tool, args) => {
    const user = await createTestUser("admin");
    const other = await createTestUser("admin");
    for (const name of ["org_id", "orgId"]) {
      const result = await callTool(user.token, tool, { ...args, [name]: other.orgId });
      expect(result.isError, `${tool} with ${name}`).toBe(true);
      // The refusal names the input, so it isn't some other error.
      expect(result.content[0]!.text).toContain(name);
      expect(JSON.stringify(result)).not.toContain(other.userId);
    }
  });

  it("no tool has a company or user input, at any depth", async () => {
    const { token } = await createTestUser("admin");
    const tools = await listTools(token);
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of tools) {
      const names = inputNames(tool.inputSchema);
      expect(names.filter((n) => /^(org|organi[sz]ation|company|tenant|user|member)(_?id)?$/i.test(n)), tool.name).toEqual([]);
      expect((tool.inputSchema as { additionalProperties?: unknown }).additionalProperties, `${tool.name} refuses unknown inputs`).toBe(false);
    }
  });
});

/** Every property name in a JSON Schema, including those of nested objects and lists. */
function inputNames(schema: unknown): string[] {
  if (typeof schema !== "object" || schema === null) return [];
  return Object.entries(schema).flatMap(([key, value]) => [
    ...(key === "properties" ? Object.keys(value as object) : []),
    ...inputNames(value),
  ]);
}

describe("the tier", () => {
  const setTier = (orgId: string, tier: string, binding: string | null) =>
    env.AUTH_DB.prepare(`INSERT INTO "tenants" ("org_id", "tier", "binding") VALUES (?, ?, ?)`).bind(orgId, tier, binding).run();
  afterEach(() => vi.restoreAllMocks());

  // A typing mistake, the shared database itself, and a name every object has.
  it.each(["HYPERDRIVE_TYPO", "HYPERDRIVE", "constructor"])("fails with the binding %s, instead of using the shared database", async (binding) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { orgId, token } = await createTestUser("admin");
    await makeEnterprise(orgId, binding);
    // Rows waiting in the shared database would be found if a call went there.
    await asOwner((c) => c.query("INSERT INTO sales.customers (org_id, name, email, city) VALUES ($1, 'WRONG PLACE', 'w@mart.example', 'Lahore')", [orgId]));

    // A complete draft, so submit_draft gets as far as choosing the database.
    await callTool(token, "add_to_draft", { customer: "WRONG PLACE", items: [{ product: "Tea", quantity: 1 }] });

    for (const [tool, args] of VALID_CALLS.filter(([name]) => ![...D1_TOOLS, ...DRAFT_TOOLS].includes(name))) {
      const result = await callTool(token, tool, args);
      expect(result.isError, tool).toBe(true);
      expect(JSON.stringify(result)).not.toContain("WRONG PLACE");
    }
    // The log says which company and request, and nothing about the data.
    expect(log.mock.calls[0]).toEqual([{ orgId, requestId: expect.any(String), tool: expect.any(String), error: "Error" }]);
  });

  it("refuses an unknown tier, and a binding that doesn't fit the tier", async () => {
    const { orgId } = await createTestUser("admin");
    await expect(setTier(orgId, "gold", null)).rejects.toThrow(/CHECK/);
    await expect(setTier(orgId, "enterprise", null)).rejects.toThrow(/CHECK/);
    await expect(setTier(orgId, "enterprise", "")).rejects.toThrow(/CHECK/);
    await expect(setTier(orgId, "shared", "HYPERDRIVE_ENTERPRISE")).rejects.toThrow(/CHECK/);
  });

  it("refuses a second company on the same dedicated database", async () => {
    await makeEnterprise((await createTestUser("admin")).orgId, "HYPERDRIVE_ONE");
    await expect(makeEnterprise((await createTestUser("admin")).orgId, "HYPERDRIVE_ONE")).rejects.toThrow(/UNIQUE/);
  });
});

// The server has no prompts, and its resources hold no company data yet. This
// small test-only server shows that their handlers get the same context as
// tools, for the day one is added.
describe("resource and prompt handlers", () => {
  const tenant: TenantContext = { orgId: "orgA", userId: "u1", role: "member", tier: "shared", requestId: "r1" };
  const handler = createMcpHandler(
    () => {
      const server = new McpServer({ name: "test-only", version: "1.0.0" });
      server.registerResource("whoami", "test://whoami", {}, (uri, ctx) => ({
        contents: [{ uri: uri.href, text: JSON.stringify(requireTenant(ctx)) }],
      }));
      server.registerPrompt("whoami", {}, (ctx) => ({
        messages: [{ role: "user", content: { type: "text", text: JSON.stringify(requireTenant(ctx)) } }],
      }));
      return server;
    },
    { route: "/mcp" },
  );

  async function ask(method: string, name: string, params: Record<string, string>, extra: Record<string, unknown>): Promise<string> {
    const request = new Request(MCP_URL, {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": method,
        "mcp-name": name,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
          },
        },
      }),
    });
    return (await handler.fetch(request, { authInfo: { token: "t", clientId: "test", scopes: [], extra } })).text();
  }

  it.each([
    ["resources/read", "test://whoami", { uri: "test://whoami" }],
    ["prompts/get", "whoami", { name: "whoami" }],
  ])("%s sees the tenant context, and nothing without one", async (method, name, params) => {
    const answer = await ask(method, name, params, { tenant });
    for (const value of ["orgA", "u1", "member", "shared", "r1"]) expect(answer).toContain(value);
    expect(await ask(method, name, params, {})).not.toContain("orgA");
  });
});
