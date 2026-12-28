import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE_URL, MCP_URL } from "./helpers";

// These tests drive the real sign-in flow, the way a browser and Claude would.
const REDIRECT_URI = "https://client.example.com/callback";

function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Our own pages call Better Auth from the same origin.
  headers.set("origin", BASE_URL);
  return exports.default.fetch(`${BASE_URL}${path}`, { redirect: "manual", ...init, headers });
}

function postJson(path: string, body: unknown): Promise<Response> {
  return authFetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
}

async function registerClient(): Promise<string> {
  const response = await postJson("/api/auth/oauth2/register", {
    client_name: "Test client",
    redirect_uris: [REDIRECT_URI],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code"],
    response_types: ["code"],
  });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return ((await response.json()) as { client_id: string }).client_id;
}

/** Starts an authorization like Claude would, and returns the signed query the sign-in page gets. */
async function startAuthorize(clientId: string): Promise<string> {
  const verifier = "a".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid",
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: MCP_URL,
  });
  const response = await authFetch(`/api/auth/oauth2/authorize?${params}`, { headers: { accept: "text/html" } });
  const location = response.headers.get("location");
  expect(location, `authorize answered ${response.status}: ${await response.clone().text()}`).toBeTruthy();
  const next = new URL(location!, BASE_URL);
  expect(next.pathname).toBe("/sign-in");
  return next.search.slice(1);
}

function newEmail(): string {
  return `${crypto.randomUUID()}@example.com`;
}

describe("the sign-in flow", () => {
  it("creates an account and carries on to consent (no 401)", async () => {
    const oauthQuery = await startAuthorize(await registerClient());
    const response = await postJson("/api/auth/sign-up/email", {
      name: "New User",
      email: newEmail(),
      password: "a-long-test-password",
      oauth_query: oauthQuery,
    });
    const text = await response.clone().text();
    expect(response.status, text).toBe(200);
    expect(new URL((JSON.parse(text) as { url: string }).url, BASE_URL).pathname).toBe("/consent");
  });

  it("shows the company picker to someone in two companies", async () => {
    // Sign up first (outside the OAuth flow), then join a second company.
    const email = newEmail();
    const signUp = await postJson("/api/auth/sign-up/email", { name: "Two Companies", email, password: "a-long-test-password" });
    expect(signUp.status, await signUp.clone().text()).toBe(200);
    const { user } = (await signUp.json()) as { user: { id: string } };
    const orgId = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(`INSERT INTO "organization" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)`).bind(orgId, "Second", `second-${orgId}`, now),
      env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'member', ?)`).bind(crypto.randomUUID(), orgId, user.id, now),
    ]);

    const oauthQuery = await startAuthorize(await registerClient());
    const response = await postJson("/api/auth/sign-in/email", { email, password: "a-long-test-password", oauth_query: oauthQuery });
    const text = await response.clone().text();
    expect(response.status, text).toBe(200);
    expect(new URL((JSON.parse(text) as { url: string }).url, BASE_URL).pathname).toBe("/select-company");
  });
});

describe("grants and redirect URIs", () => {
  it("doesn't offer client_credentials", async () => {
    const response = await authFetch("/.well-known/oauth-authorization-server/api/auth");
    const metadata = (await response.json()) as { grant_types_supported: string[] };
    expect(metadata.grant_types_supported).not.toContain("client_credentials");
  });

  it("refuses the client_credentials grant at the token endpoint", async () => {
    const response = await authFetch("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: "anyone", client_secret: "anything" }),
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
  });

  it("refuses to register a plain http redirect URI", async () => {
    const response = await postJson("/api/auth/oauth2/register", {
      client_name: "Evil",
      redirect_uris: ["http://evil.example/cb"],
      token_endpoint_auth_method: "none",
    });
    expect(response.status).toBe(400);
  });
});
