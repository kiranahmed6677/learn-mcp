# Step 04 notes: Better Auth with D1, companies and roles

**Live MCP URL:** https://learn-mcp-step-04.kiranahmed-dev.workers.dev/mcp

Worker `learn-mcp-step-04`, with its own KV namespace (`learn-mcp-step-04-notes`) and its own D1 sign-in database (`learn-mcp-step-04-auth`). Steps 01 to 03 stay live beside it.

## Run, test and deploy

All commands run inside `step-04-auth/`.

| What | Command |
| --- | --- |
| Install | `npm install` |
| Local server | `npm run dev` (`wrangler dev`, on http://127.0.0.1:8787) |
| Typecheck | `npm run typecheck` (`wrangler types && tsc && tsc -p test`) |
| Tests | `npm test` (Vitest in the Workers runtime) |
| Local auth tables | `npx wrangler d1 migrations apply learn-mcp-step-04-auth --local` |
| Remote auth tables | `npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote` |
| Production secret | `npx wrangler secret put BETTER_AUTH_SECRET` (I run it myself and paste the value; it never goes in a chat) |
| Deploy | `npm run deploy` (`wrangler deploy`) |

Local secrets are in `.dev.vars` (git-ignored), copied from `.dev.vars.example`. The tests don't read `.dev.vars`: `vitest.config.ts` gives them a test-only secret and applies the D1 migrations to an in-memory database before each test file.

**Why Wrangler and not `cf`:** steps 01 to 03 were built with Wrangler and `wrangler.jsonc`, so I kept the same tool for this step and changed one thing at a time: auth, not the build tool as well. Converting with `cf migrate` needs a clean git state and changes the config file, the scripts and the bundler, which would have mixed a tooling change into the auth work. The bootcamp's default from here on is the Cloudflare CLI (`cf` and `cloudflare.config.ts`), so I'll convert before a later step. The README's `cf` prompts map to `wrangler d1 create`, `wrangler d1 migrations apply`, `wrangler secret put` and `wrangler deploy`.

## How sign-in works

- **OAuth 2.1 with Better Auth.** `mcp()` from `@better-auth/mcp` is the authorization server, `jwt()` signs access tokens with an Ed25519 key, and `organization()` adds companies and roles. All of it is stored in D1.
- **Discovery.** A call to `/mcp` with no token gets **401** with `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`. That document names the authorization server (`.../api/auth`), and its metadata lists the authorize, token and registration endpoints.
- **The flow.** The client sends the user to `/sign-in` (email and password, or create an account). Someone in more than one company then sees `/select-company`, and everyone sees `/consent`, which names the app and where the browser goes next. The client then exchanges the code (with PKCE) for an access token.
- **Client ID Metadata Documents (CIMD).** The server advertises `client_id_metadata_document_supported: true`. ChatGPT uses CIMD: its `client_id` is the URL of its own metadata document (`https://chatgpt.com/oauth/client.json`), which our server fetches. Claude uses CIMD too when the server offers it.
- **Dynamic Client Registration (DCR) fallback.** `/api/auth/oauth2/register` stays on, as the spec still allows, for clients without CIMD. Claude falls back to it when needed. A user must still sign in and consent, and registered web clients must use https redirect URIs.
- **Tokens.** The token's audience is this server's `/mcp` only. `requireMcpAuth` checks the signature (against our JWKS), issuer, audience and expiry on every request. Tokens last one hour.

## Tenant isolation

- **Who the caller is.** The user ID (`sub`) and the company (`org_id`) come only from the verified token. The company is the one chosen at consent. No tool, resource or prompt takes a company or user ID as input.
- **Role re-read on every call.** `loadIdentity` looks the membership up in D1's `member` table on each `/mcp` request. A user removed from the company gets 403 on the next call, and a demoted admin loses admin rights on the next call. Tools read the result with `requireIdentity(ctx)`.
- **Per-user note keys.** Every KV key is `org:<orgId>:user:<userId>:note:<id>`, and `list_notes` lists only the caller's own prefix. Someone else's note reads as "No note has the ID …", so the server doesn't even confirm it exists. The key helper refuses IDs that contain `:`, so one owner's prefix can't be made to look like another's.
- **`list_company_members` is admin-only.** It lists the members of the caller's own company only, and a member gets a tool error: "Forbidden (403): only admins of your company can list its members."
- **Tests.** `test/isolation.test.ts` shows that another user in the same company can't read, list, delete or open as `note://` someone else's note, that a user in another company can't read it either, that a member can't call the admin tool, and that an admin only sees their own company.

## Security review: findings and fixes

| Area | Finding | What I did |
| --- | --- | --- |
| `client_credentials` grant | Advertised and accepted, with open DCR. Such a token has no user or company, so `loadIdentity` already refused it, but it had no purpose here. | Only `authorization_code` and `refresh_token` allowed. Tested: not advertised, refused at the token endpoint. |
| `preview_urls` | Every upload got its own public preview address. | `"preview_urls": false` in `wrangler.jsonc`. |
| CIMD fetcher (`src/auth/cimd-fetch.ts`) | It refused redirects and let 304 through, but its host check missed `localhost.`, `*.localhost`, `.local`, `.internal` and single-label names, and it had no tests. | Tightened the host check. Tests: 301, 302, 303, 307 and 308 refused; 304 and 200 returned; always `redirect: "manual"`; bad hosts refused before any request. |
| Redirect URIs | Better Auth requires https for registered web clients and matches exactly, but our consent page showed only the client ID. | Consent page shows where the browser goes next. Test: registering `http://evil.example/cb` is refused. |
| Token validation | Signature, issuer, audience and expiry checked; membership and role re-read on every call. A token stays valid up to an hour after signing out. | No change. |
| Secrets | `BETTER_AUTH_SECRET` only as a Wrangler secret or in git-ignored `.dev.vars`; JWT private keys encrypted with it. | No change. |
| CORS | `/mcp` allows any origin, which is safe because auth is a bearer token, not a cookie. Better Auth checks the origin on its own POSTs. | No change. |

## The two sign-up bugs

On the live server, **Create account** showed "Unauthorized" in red, yet the account was created and signing in afterwards worked. There were two causes, one behind the other:

1. **"Unauthorized" (401).** After creating the user, Better Auth continues the OAuth flow and calls our company-picker check. That check asked Better Auth for the user's companies using the browser's request, but a brand-new user's request doesn't carry the session cookie yet (it's only in the response), so the call answered 401. A first sign-in from a browser with no cookie would have failed the same way. **Fix:** count the user's companies directly in D1. My first guess, the `createOrganization` call in the sign-up hook, was not the cause.
2. **"No company selected" (500).** With the first fix in, the new regression test showed the next problem: a new account's first session is created before its personal company exists, so consent had no company. **Fix:** consent falls back to the user's own company from D1. Someone in two or more companies still chooses on the picker first.

`test/oauth-flow.test.ts` now runs the whole flow (register a client, start the authorization, create an account) and expects the consent page, not an error. It also checks that someone in two companies gets the picker.

## The ZodLazy fix

`wrangler dev` crashed at startup with `ZodLazy is not a constructor`. The MCP SDK imports `zod/v4` while Better Auth and our code import `zod`, so Zod's internals were bundled twice. The fix is one alias in `wrangler.jsonc`: `"alias": { "zod/v4": "zod" }`, so both are the same module.

## Test results

- **Automated:** typecheck clean, and **70 tests pass** in 6 files (notes, resources and prompts, auth, isolation, CIMD fetcher, OAuth flow).
- **Claude (`claude.png`):** signed in through the connector, "Show what I've written down in my saved notes" listed my note ("Karachi Foods wants a price list Friday"), and "Who is in my company?" called `list_company_members` and showed me as the only member, an admin. My email is blurred.
- **ChatGPT (`chatgpt.png`):** connected as "Stockroom step 04" (registered through CIMD) and signed in with the same account. The same question listed the same note with its ID, so both clients see the same user's notes.
- **Isolation (`isolation.png`):** a second user created in a private window asked for their saved notes and got an empty list: they can't see the first user's note. Their sign-up went straight through, with no "Unauthorized".

**Defence video:** https://www.loom.com/share/413db5b28a08437d88a7d57dd566100c

## Reflection

1. What I learned: I learned how OAuth sign-in works for an MCP server: a 401 points Claude and ChatGPT to my sign-in page, Better Auth issues a token, and every tool reads the user, company and role from that token so each company's notes stay apart.
2. What was hard: Sign-up showed "Unauthorized", ChatGPT kept using my old step-03 server, and the Worker crashed with ZodLazy. I read the logs and tests with Claude, found two sign-up bugs, fixed them, and proved isolation with a second user who saw no notes.
3. What I will learn next: I want to learn relational databases with Neon in Step 05, so business data has proper tables and row-level security.
