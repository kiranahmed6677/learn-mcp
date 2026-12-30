import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { loadTenant } from "../src/tenant/context";
import { createTestUser, MCP_URL, mintToken } from "./helpers";

function listTools(token?: string): Promise<Response> {
  return exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host; the MCP handler checks it on localhost.
      host: "localhost:8787",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
}

describe("/mcp requires a valid token", () => {
  it("answers 401 with discovery info when the token is missing", async () => {
    const response = await listTools();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("refuses a token that is not one of ours", async () => {
    expect((await listTools("not-a-real-token")).status).toBe(401);
  });

  it("refuses a token minted for another server", async () => {
    const { userId, orgId } = await createTestUser();
    const token = await mintToken({ sub: userId, org_id: orgId }, { audience: "https://other.example/mcp" });
    expect((await listTools(token)).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const { userId, orgId } = await createTestUser();
    const token = await mintToken({ sub: userId, org_id: orgId }, { expiresAt: Math.floor(Date.now() / 1000) - 60 });
    expect((await listTools(token)).status).toBe(401);
  });

  it("serves a signed-in member", async () => {
    const { token } = await createTestUser("member");
    const response = await listTools(token);
    // On failure, show the server's own reason (the 403 message from loadTenant).
    expect(response.status, await response.clone().text()).toBe(200);
  });

  it("answers 403 once the user is removed from the company", async () => {
    const { userId, token } = await createTestUser("member");
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(userId).run();
    const response = await listTools(token);
    expect(response.status).toBe(403);
    // Our own refusal from loadTenant, not some other 403 (such as the Host check).
    expect(await response.text()).toContain("no longer a member");
  });
});

describe("loadTenant", () => {
  it("reads the role from the database on every request", async () => {
    const { userId, orgId } = await createTestUser("admin");
    const claims = { sub: userId, org_id: orgId, azp: "test-client" };
    expect(await loadTenant(claims, env.AUTH_DB)).toMatchObject({ ok: true, tenant: { role: "admin", orgId, userId, tier: "shared" } });

    // Demoted between two requests: the very next one sees it.
    await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ?`).bind(userId).run();
    expect(await loadTenant(claims, env.AUTH_DB)).toMatchObject({ ok: true, tenant: { role: "member" } });
  });

  it("refuses a token with no company", async () => {
    const { userId } = await createTestUser();
    expect(await loadTenant({ sub: userId, azp: "test-client" }, env.AUTH_DB)).toMatchObject({ ok: false });
  });

  it("refuses a role this server doesn't know", async () => {
    const { userId, orgId } = await createTestUser("guest");
    expect(await loadTenant({ sub: userId, org_id: orgId, azp: "test-client" }, env.AUTH_DB)).toMatchObject({ ok: false });
  });
});
