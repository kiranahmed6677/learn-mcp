import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import type { Client } from "pg";
import { auth } from "../src/auth/auth";
import { withConnection } from "../src/db/client";
import { tenantObjectName } from "../src/tenant/names";

export const BASE_URL = "http://localhost:8787";
export const MCP_URL = `${BASE_URL}/mcp`;

/** Connects as the database owner, to prepare or check data. The Worker itself never can. */
export function asOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withConnection((env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL, fn);
}

/** The same for the database that plays the enterprise company's own. */
export function asEnterpriseOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withConnection((env as unknown as { TEST_ENTERPRISE_OWNER_DATABASE_URL: string }).TEST_ENTERPRISE_OWNER_DATABASE_URL, fn);
}

/** Puts a company on the enterprise tier. A binding belongs to one company, so once per test file. */
export async function makeEnterprise(orgId: string, binding: string = "HYPERDRIVE_ENTERPRISE"): Promise<void> {
  await env.AUTH_DB.prepare(`INSERT INTO "tenants" ("org_id", "tier", "binding") VALUES (?, 'enterprise', ?)`).bind(orgId, binding).run();
}

/**
 * Connects exactly as the Worker does, but with no company set (forTenant sets
 * it for tools). That is the connector role, except in test/queries/.
 */
export function asWorker<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  return withConnection(env.HYPERDRIVE.connectionString, fn);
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

export interface RpcReply {
  status: number;
  text: string;
  /** The JSON-RPC message, when the status is 200. */
  message: { result?: unknown; error?: { code: number; message: string } };
}

/** Sends one MCP request as a signed-in user and returns the whole reply, error or not. */
export async function rpc(token: string, method: string, params: Record<string, unknown> = {}): Promise<RpcReply> {
  const name = params.name ?? params.uri; // the spec's mcp-name header: a tool's or prompt's name, or a resource's URI
  const response = await exports.default.fetch(MCP_URL, {
    method: "POST",
    headers: {
      // Real clients always send Host; the MCP handler checks it on localhost.
      host: "localhost:8787",
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(typeof name === "string" ? { "mcp-name": name } : {}),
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
  const text = await response.text();
  if (response.status !== 200) return { status: response.status, text, message: {} };
  // A reply is either plain JSON or a one-message SSE stream ("data: {...}").
  const dataLine = text.split("\n").find((line) => line.startsWith("data: "));
  return { status: 200, text, message: JSON.parse(dataLine ? dataLine.slice("data: ".length) : text) as RpcReply["message"] };
}

/** The same, for a request that should work: returns only the result. */
async function request<T>(token: string, method: string, params: Record<string, unknown>): Promise<T> {
  const { status, text, message } = await rpc(token, method, params);
  if (status !== 200) throw new Error(`${method}: HTTP ${status} ${text}`);
  return message.result as T;
}

export interface ToolResult {
  isError?: boolean;
  content: { type: string; text: string }[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool's output has its own shape
  structuredContent?: any;
}

/** Calls a tool as a signed-in user, and gives back whatever it answers. */
export function callToolAsIs(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return request(token, "tools/call", { name, arguments: args });
}

/**
 * The same, but it throws when the write limit refuses the call. Without this, a
 * test that expects a refusal would pass for the wrong reason and prove nothing.
 * A test with many writes calls forgetWriteCalls first.
 */
export async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const result = await callToolAsIs(token, name, args);
  if (result.isError && result.content[0]?.text.startsWith("Too many changes")) {
    throw new Error(`${name} was refused by the write limit, not by what this test checks. Use forgetWriteCalls.`);
  }
  return result;
}

/** As if the user's last write calls were more than 60 seconds ago. */
export function forgetWriteCalls(user: Pick<TestUser, "orgId" | "userId">): Promise<void> {
  return runInDurableObject(env.USER_STATE.getByName(tenantObjectName(user)), (_, state) => {
    state.storage.kv.delete("writeCalls");
  });
}

/** The tools the server offers a signed-in user. */
export async function listTools(token: string): Promise<{ name: string; description?: string; annotations?: Record<string, boolean>; inputSchema?: unknown; _meta?: { ui?: { resourceUri?: string } } }[]> {
  return (await request<{ tools: { name: string }[] }>(token, "tools/list", {})).tools;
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
