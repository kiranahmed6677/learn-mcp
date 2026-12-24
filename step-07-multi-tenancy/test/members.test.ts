import { env, exports } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { BASE_URL, callTool, createTestUser, MCP_URL, mintToken, type TestUser } from "./helpers";

const newEmail = () => `${crypto.randomUUID()}@example.com`;
const emailOf = (user: TestUser) => `${user.userId}@example.com`;
const invite = (token: string, email: string, role?: string) => callTool(token, "invite_member", { email, ...(role ? { role } : {}) });
const remove = (token: string, email: string) => callTool(token, "remove_member", { email });
const idOf = (link: string) => new URL(link).searchParams.get("id")!;
const count = async (sql: string, ...values: string[]) => (await env.AUTH_DB.prepare(sql).bind(...values).first<{ n: number }>())!.n;
const isMember = (userId: string, orgId: string) =>
  count(`SELECT count(*) AS n FROM "member" WHERE "userId" = ? AND "organizationId" = ?`, userId, orgId);

/** A person at a browser: keeps cookies, and calls Better Auth as our own pages do. */
class Browser {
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

let admin: TestUser;
beforeEach(async () => {
  admin = await createTestUser("admin");
});

describe("invite_member", () => {
  it("lets the invited person join with the invited role, and only this company", async () => {
    const email = newEmail();
    const invited = await invite(admin.token, email.toUpperCase(), "member"); // any case
    expect(invited.structuredContent).toMatchObject({ email, role: "member", renewed: false });
    const link = invited.structuredContent.link as string;
    expect(link).toMatch(/^http:\/\/localhost:8787\/accept-invitation\?id=/);

    const person = new Browser();
    const userId = await person.signUp(email, { verified: true });
    const response = await person.accept(link);
    expect(response.status, await response.clone().text()).toBe(200);

    const token = await mintToken({ sub: userId, org_id: admin.orgId });
    const { companies } = (await callTool(token, "list_my_companies")).structuredContent;
    expect(companies).toHaveLength(2); // this one and their own personal company
    expect(companies).toContainEqual({ name: "Test Company", role: "member", current: true });
    // A second use of the link does nothing.
    expect((await person.accept(link)).status).toBe(400);
  });

  it("can't be accepted by another person, without a verified email, or signed out", async () => {
    const email = newEmail();
    const { link } = (await invite(admin.token, email)).structuredContent;

    const stranger = new Browser();
    const strangerId = await stranger.signUp(newEmail(), { verified: true });
    expect((await stranger.accept(link)).status).toBe(403);

    const unverified = new Browser();
    const userId = await unverified.signUp(email, { verified: false });
    const refused = await unverified.accept(link);
    expect(refused.status).toBe(403);
    expect(await refused.text()).toMatch(/verif/i); // the page looks for this word

    expect((await new Browser().accept(link)).status).toBe(401);
    expect([await isMember(strangerId, admin.orgId), await isMember(userId, admin.orgId)]).toEqual([0, 0]);
  });

  it("can't be accepted after it expired", async () => {
    const email = newEmail();
    const { link } = (await invite(admin.token, email)).structuredContent;
    await env.AUTH_DB.prepare(`UPDATE "invitation" SET "expiresAt" = '2026-01-01T00:00:00.000Z' WHERE "id" = ?`).bind(idOf(link)).run();
    const person = new Browser();
    await person.signUp(email, { verified: true });
    expect((await person.accept(link)).status).toBe(400);
  });

  it("renews the open invitation instead of making a second one", async () => {
    const email = newEmail();
    const first = (await invite(admin.token, email)).structuredContent;
    const second = (await invite(admin.token, email, "admin")).structuredContent;
    expect(second).toMatchObject({ link: first.link, role: "admin", renewed: true });
    expect(await count(`SELECT count(*) AS n FROM "invitation" WHERE "email" = ?`, email)).toBe(1);
  });

  it("refuses someone who is already a member, and a bad address", async () => {
    const member = await createTestUser("member", admin.orgId);
    expect((await invite(admin.token, emailOf(member))).content[0]!.text).toContain("already in your company");
    expect((await invite(admin.token, "not-an-address")).isError).toBe(true);
  });

  it("answers the same whether or not the address has an account in another company", async () => {
    const elsewhere = await createTestUser("member"); // another company
    const shape = ({ structuredContent: s }: Awaited<ReturnType<typeof invite>>) => ({ ...s, email: "", link: "", expiresAt: "" });
    expect(shape(await invite(admin.token, emailOf(elsewhere)))).toEqual(shape(await invite(admin.token, newEmail())));
  });
});

describe("remove_member", () => {
  it("takes away access on the very next call, and leaves nothing to reconnect with", async () => {
    const member = await createTestUser("member", admin.orgId);
    const now = new Date().toISOString();
    await env.AUTH_DB.batch([
      env.AUTH_DB.prepare(`INSERT INTO "oauthClient" ("id", "clientId", "redirectUris") VALUES ('c-remove', 'c-remove', '[]')`),
      ...[admin.orgId, "another-company"].map((org) =>
        env.AUTH_DB.prepare(
          `INSERT INTO "oauthRefreshToken" ("id", "token", "clientId", "userId", "referenceId", "expiresAt", "createdAt", "scopes") VALUES (?, ?, 'c-remove', ?, ?, ?, ?, '[]')`,
        ).bind(crypto.randomUUID(), crypto.randomUUID(), member.userId, org, now, now),
      ),
    ]);
    expect((await callTool(member.token, "list_orders")).isError).toBeFalsy();

    expect((await remove(admin.token, emailOf(member))).structuredContent).toMatchObject({ removed: "member" });
    await expect(callTool(member.token, "list_orders")).rejects.toThrow(/HTTP 403 .*no longer a member/);
    // Only this company's token is gone.
    const left = await env.AUTH_DB.prepare(`SELECT "referenceId" AS org FROM "oauthRefreshToken" WHERE "userId" = ?`).bind(member.userId).all();
    expect(left.results).toEqual([{ org: "another-company" }]);
  });

  it("withdraws an open invitation, so its link stops working", async () => {
    const email = newEmail();
    const { link } = (await invite(admin.token, email)).structuredContent;
    expect((await remove(admin.token, email)).structuredContent).toEqual({ email, removed: "invitation" });
    const person = new Browser();
    await person.signUp(email, { verified: true });
    expect((await person.accept(link)).status).toBe(400);
  });

  it("refuses to remove yourself", async () => {
    expect((await remove(admin.token, emailOf(admin))).content[0]!.text).toContain("can't remove yourself");
    expect(await isMember(admin.userId, admin.orgId)).toBe(1);
  });

  it("can't touch another company, and answers as if the person didn't exist", async () => {
    const other = await createTestUser("admin");
    const { link } = (await invite(other.token, "guest@mart.example")).structuredContent;
    const theirs = await remove(admin.token, emailOf(other));
    const nobody = await remove(admin.token, "nobody@mart.example");
    expect(theirs.isError).toBe(true);
    expect(theirs.content[0]!.text.replace(emailOf(other), "X")).toBe(nobody.content[0]!.text.replace("nobody@mart.example", "X"));
    expect((await remove(admin.token, "guest@mart.example")).isError).toBe(true);
    expect(await isMember(other.userId, other.orgId)).toBe(1);
    expect(await count(`SELECT count(*) AS n FROM "invitation" WHERE "id" = ?`, idOf(link))).toBe(1);
  });

  it("lets a removed person connect again to their other company, instead of a 403 for ever", async () => {
    // They join, which makes this the company chosen in their browser.
    const email = newEmail();
    const person = new Browser();
    const userId = await person.signUp(email, { verified: true });
    await person.accept((await invite(admin.token, email)).structuredContent.link);
    const chosen = () =>
      env.AUTH_DB.prepare(`SELECT "activeOrganizationId" AS org FROM "session" WHERE "userId" = ?`).bind(userId).first<{ org: string | null }>();
    expect(await chosen()).toEqual({ org: admin.orgId });

    await remove(admin.token, email);
    expect(await chosen()).toEqual({ org: null });
    // Even with the old choice still there, the new token must not be for it.
    await env.AUTH_DB.prepare(`UPDATE "session" SET "activeOrganizationId" = ? WHERE "userId" = ?`).bind(admin.orgId, userId).run();
    const token = await connect(person);
    const { companies } = (await callTool(token, "list_my_companies")).structuredContent;
    expect(companies).toEqual([{ name: "Invited Person's company", role: "admin", current: true }]);
  });
});

/** Connects a client the way Claude does, for someone already signed in, and returns the access token. */
async function connect(person: Browser): Promise<string> {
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

describe("members and admin tools", () => {
  it.each([
    ["update_company_settings", { currency: "PKR" }],
    ["invite_member", { email: "guest@mart.example" }],
    ["remove_member", { email: "guest@mart.example" }],
    ["list_company_members", {}],
  ])("%s refuses a member with a 403 error", async (tool, args) => {
    const member = await createTestUser("member", admin.orgId);
    const result = await callTool(member.token, tool, args);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/Forbidden \(403\).*Your role is member/);
    expect(result.structuredContent).toBeUndefined();
  });

  it("a refused member changes nothing", async () => {
    const member = await createTestUser("member", admin.orgId);
    const target = await createTestUser("member", admin.orgId);
    const email = newEmail();
    await invite(member.token, email);
    await remove(member.token, emailOf(target));
    expect(await count(`SELECT count(*) AS n FROM "invitation" WHERE "email" = ?`, email)).toBe(0);
    expect(await isMember(target.userId, admin.orgId)).toBe(1);
  });
});

describe("the sign-in database", () => {
  it("allows one membership per person per company", async () => {
    await expect(
      env.AUTH_DB.prepare(`INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'member', ?)`)
        .bind(crypto.randomUUID(), admin.orgId, admin.userId, new Date().toISOString())
        .run(),
    ).rejects.toThrow(/UNIQUE/);
  });

  it("doesn't let a browser delete a company", async () => {
    const person = new Browser();
    const userId = await person.signUp(newEmail(), { verified: true });
    const company = await env.AUTH_DB.prepare(`SELECT "organizationId" AS id FROM "member" WHERE "userId" = ?`).bind(userId).first<{ id: string }>();
    expect((await person.send("/api/auth/organization/delete", { organizationId: company!.id })).status).toBeGreaterThanOrEqual(400);
    expect(await isMember(userId, company!.id)).toBe(1);
  });

  it("serves the invitation page, which can't be framed", async () => {
    const page = await exports.default.fetch(`${BASE_URL}/accept-invitation?id=x`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });
});
