import { env } from "cloudflare:workers";
import { auth } from "../src/auth/auth";

export const BASE_URL = "http://localhost:8787";
export const MCP_URL = `${BASE_URL}/mcp`;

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
