import { env, exports } from "cloudflare:workers";
import { expect } from "vitest";
import { BASE_URL, MCP_URL } from "./helpers";

/** The invitation's id, from its link. */
export const idOf = (link: string) => new URL(link).searchParams.get("id")!;

/** A person at a browser: keeps cookies, and calls Better Auth as our own pages do. */
export class Browser {
  #cookies = new Map<string, string>();
  async send(path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const response = await exports.default.fetch(`${BASE_URL}${path}`, {
      redirect: "manual",
      method: body === undefined ? "GET" : "POST",
      headers: {
        origin: BASE_URL,
        accept: "application/json",
        "content-type": "application/json",
        cookie: [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      this.#cookies.set(pair!.slice(0, pair!.indexOf("=")), pair!.slice(pair!.indexOf("=") + 1));
    }
    return response;
  }
  async signUp(email: string, { verified }: { verified: boolean }): Promise<string> {
    const response = await this.send("/api/auth/sign-up/email", { name: "Invited Person", email, password: "a-long-test-password" });
    expect(response.status, await response.clone().text()).toBe(200);
    const { user } = (await response.json()) as { user: { id: string } };
    if (verified) await env.AUTH_DB.prepare(`UPDATE "user" SET "emailVerified" = 1 WHERE "id" = ?`).bind(user.id).run();
    return user.id;
  }
  accept(link: string): Promise<Response> {
    return this.send("/api/auth/organization/accept-invitation", { invitationId: idOf(link) });
  }
}

/** Connects a client the way Claude does, for someone already signed in, and returns the access token. */
export async function connect(person: Browser): Promise<string> {
  const redirect = "https://client.example.com/callback";
  const verifier = "a".repeat(64);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = Buffer.from(digest).toString("base64url");
  const registered = await person.send("/api/auth/oauth2/register", {
    client_name: "Test client", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code"], response_types: ["code"],
  });
  const { client_id } = (await registered.json()) as { client_id: string };
  const query = new URLSearchParams({
    response_type: "code", client_id, redirect_uri: redirect, scope: "openid", state: "s", code_challenge: challenge, code_challenge_method: "S256", resource: MCP_URL,
  });
  const authorize = await person.send(`/api/auth/oauth2/authorize?${query}`, undefined, { accept: "text/html" });
  const consentPage = new URL(authorize.headers.get("location")!, BASE_URL);
  expect(consentPage.pathname).toBe("/consent");
  const consent = await person.send("/api/auth/oauth2/consent", { accept: true, oauth_query: consentPage.search.slice(1) });
  const code = new URL(((await consent.json()) as { url: string }).url).searchParams.get("code")!;
  const response = await exports.default.fetch(`${BASE_URL}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", client_id, code, redirect_uri: redirect, code_verifier: verifier, resource: MCP_URL }),
  });
  const { access_token } = (await response.json()) as { access_token: string };
  return access_token;
}
