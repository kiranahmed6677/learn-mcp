import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { auth } from "../src/auth/auth";
import { withConnection } from "../src/db/client";

export const BASE_URL = "http://localhost:8787";
export const MCP_URL = `${BASE_URL}/mcp`;

/** Connects as the database owner, to prepare or check data. The Worker itself never can. */
export function asOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withConnection((env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL, fn);
}

export interface TestUser {
  userId: string;
  orgId: string;
  token: string;
}

/**
 * Puts a user, a company and a membership straight into the test D1, and mints
 * an access token for them. Direct SQL keeps tests fast; the sign-in flow itself
 * is checked by hand against claude.ai and ChatGPT.
 */
export async function createTestUser(role: string = "admin", orgId: string = crypto.randomUUID()): Promise<TestUser> {
  const userId = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.AUTH_DB.batch([
    env.AUTH_DB.prepare(
      `INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 0, ?, ?)`,
    ).bind(userId, "Test User", `${userId}@example.com`, now, now),
    env.AUTH_DB.prepare(
      `INSERT OR IGNORE INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`,
    ).bind(orgId, "Test Company", `test-${orgId}`, now),
    env.AUTH_DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
    ).bind(crypto.randomUUID(), orgId, userId, role, now),
  ]);
  return { userId, orgId, token: await mintToken({ sub: userId, org_id: orgId }) };
}

/** Calls a tool as a signed-in user and returns the JSON-RPC result. */
export async function callTool(
  token: string,
  name: string,
  args: Record<string, unknown> = {},
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool's output has its own shape
): Promise<{ isError?: boolean; content: { type: string; text: string }[]; structuredContent?: any }> {
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host; the MCP handler checks it on localhost.
      host: "localhost:8787",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
        },
      },
    }),
  });
  if (response.status !== 200) throw new Error(`tools/call ${name}: HTTP ${response.status} ${await response.text()}`);
  return ((await response.json()) as { result: never }).result;
}

/** Signs an access token with the server's own key, as the OAuth flow would. */
export async function mintToken(
  claims: Record<string, unknown>,
  options: { audience?: string; expiresAt?: number } = {},
): Promise<string> {
  const { token } = await auth.api.signJWT({
    body: {
      payload: { azp: "test-client", client_id: "test-client", scope: "openid", ...claims },
      overrideOptions: {
        jwt: {
          issuer: `${BASE_URL}/api/auth`,
          audience: options.audience ?? MCP_URL,
          expirationTime: options.expiresAt ?? "15m",
        },
      },
    },
  });
  return token;
}
