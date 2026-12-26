Live server: https://learn-mcp-step-07.kiranahmed-dev.workers.dev/mcp

# Step 07 notes: multi-tenancy

- **Route:** TODO: keep one of Semester edition / On my own / FDE Hackathon
- **Hours:** in class TODO · at home TODO · total TODO

One server now serves many companies. Small companies share one database. A large company can have its own. The tools don't know which kind they are working for.

Step 07 has its own Worker, D1 sign-in database, KV namespace, two Hyperdrive configs and Neon branches, so steps 05 and 06 stay live while they are graded.

## What I built and how to run it

- **Tenant context** (`src/tenant/context.ts`): on every request, the server takes the company and user from the verified token, and reads the role and tier from D1 at that moment.
- **Tenant router** (`src/tenant/router.ts`): picks the shared or the dedicated database. If a company's database is unclear, the call fails. It never falls back to the shared one.
- **Names** (`src/tenant/names.ts`): every KV key starts with the company, such as `org:<orgId>:settings`.
- **Five new tools:** `list_my_companies`, `get_company_settings`, and the admin-only `update_company_settings`, `invite_member` and `remove_member`.
- **An invitation page,** `/accept-invitation`.
- **Cross-tenant tests** in `test/tenancy/`.

All commands run inside `step-07-multi-tenancy/`. This step uses Wrangler and `wrangler.jsonc`.

| Database | Used for | Git-ignored file with its connection strings |
| --- | --- | --- |
| `step-07` | Live, shared companies | `.dev.vars.step07` |
| `step-07-dev` | Local work, shared companies | `.dev.vars.dev` |
| `step-07-test` | Test runs, in throwaway databases | `.dev.vars.test` |
| `learn-mcp-enterprise`, `production` | Live, the enterprise company | `.dev.vars.enterprise` |
| `learn-mcp-enterprise`, `dev` | Local work, the enterprise company | `.dev.vars.enterprise-dev` |

| What | Command |
| --- | --- |
| Install | `npm install` |
| Type-check | `npm run typecheck` |
| Test everything | `npm test` |
| Only the cross-tenant tests | `npm test -- --project worker test/tenancy` |
| Run locally, with both dev databases | `npm run dev` |
| Migrate every tenant database | `npm run db:migrate:all -- dev` (or `live`) |
| See which database holds each company | `npm run db:where -- live` (or `dev`), read only |

Deploying, in this order:

1. **Migrate both live Neon databases:** `npm run db:migrate:all -- live`
2. **Set the connector's password** in both: `npm run db:connector-password -- .dev.vars.step07`, then the same with `.dev.vars.enterprise`
3. **Create two Hyperdrive configs with caching off,** and a KV namespace. Put the IDs in `wrangler.jsonc`.
4. **Create the live sign-in tables:** `npx wrangler d1 migrations apply learn-mcp-step-07-auth --remote`
5. **Set the only secret:** `npx wrangler secret put BETTER_AUTH_SECRET`
6. **Deploy:** `npm run deploy`
7. **Sign up,** then add the enterprise company's row to `tenants` in D1, **before** it has any orders. Changing the tier doesn't move data.
8. **Add sample orders** with `scripts/seed-company.ts`, using the live file of the company's own database.

## My decisions

[TENANCY.md](TENANCY.md) has the full comparison of the three models.

- **Shared tables with row-level security** for most companies: one migration, and a new sign-up works at once.
- **A separate Neon project** for the enterprise company: its own storage, computer and restore.
- **No schema per company.** It repeats every migration, but companies still share one computer.
- **The `tenants` table is in D1.** The server must know the tier before it can choose a Neon database.
- **No tool switches companies.** The company is fixed in the token, so the user reconnects.
- **An invitation needs a verified email.** The server sends no email, so an operator must confirm the person first and then mark the email as verified in D1. Anyone can sign up with any address, so the operator must also ask whether the person created that account.
- **I skipped single sign-on** (instruction 6), which is optional.

## Tenant isolation: test results

**Automated:** 339 tests pass, 60 of them in `test/tenancy/`. A shared company attacks a dedicated one, then the other way round, and every attempt fails. Six planted bugs were all caught and removed. TENANCY.md, section 7, has the list.

**On the live server,** with two users. User 1 is admin of the shared company. User 2 is admin of the enterprise company, and also a member of the shared one.

| Test | Result |
| --- | --- |
| User 1 lists orders in Claude | 305 orders, in PKR |
| User 2 lists orders in ChatGPT | 306 orders, in USD, with the new SO-1306 |
| User 1 asks for User 2's order SO-1306 | Not found |
| User 2, as a member of the shared company, changes its currency | Forbidden (403), and it stayed PKR |
| User 2 picks the shared company, then the enterprise company | Each choice opened the right company. The picker did not loop |

| Screenshot | Shows |
| --- | --- |
| `claude.png` | User 1 sees 305 orders, and SO-1306 is not found |
| `chatgpt.png` | User 2 is in two companies, is connected to the enterprise one, and sees 306 orders |
| `chatgpt-member-refused.png` | User 2, as a member of the shared company, can't change its settings |

**What the screenshots cover:** the cross-company refusal is shown in Claude (User 1 asks for SO-1306, not found). ChatGPT shows a role refusal (a member can't change settings). I did not repeat the cross-company request in ChatGPT, or swap the two users between the apps. The server makes the same checks for both apps, and the automated tests cover the cross-company attacks on every tool.

### Which database did each company use?

`npm run db:where -- live` showed this after the tests:

| Company | Shared database | Enterprise database |
| --- | --- | --- |
| Shared Admin's company | 305 orders, PKR | Nothing |
| Enterprise Admin's company | Nothing | 306 orders, USD |

The two databases can't see each other. So the orders each company saw can only have come from its own one.

## Problems we hit and how we fixed them

- **An enterprise company without a database was accepted.** In SQL, a `CHECK` whose answer is `NULL` counts as passed. The rule now also says `IS NOT NULL`.
- **A removed person could get stuck.** Their browser still had the old company selected, so each reconnect would have ended in a 403. Removing a person now clears that choice, and a token is only made for a company they are still in.
- **A test that proved nothing.** The two companies live in different databases, so attacks would fail even with broken guards. The tests now also put company B's rows, marked `LEAK`, inside company A's own database.
- **A test helper emptied the KV cache,** and removed the trap for the KV test. The test now sets its own trap.

## Practice

Practice: TODO (your answers, before you open the key)

## Reflection

I learned how one server can serve many companies safely: shared tables with row-level security for most, and a separate database for an enterprise company, chosen by one tenant router.
The hardest part was testing with two users, because the browser kept me signed in as the first one; I got past it by clearing the site cookies and using the company picker.
Next I want to learn single sign-on, so a company's staff can join with their own login provider.
