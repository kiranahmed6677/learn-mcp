# Tenancy: how companies are kept apart

A **tenant** is one customer company. This server is one deployment that serves many companies. No company may ever see another company's data.

## 1. The three models

| | Shared tables with row-level security (RLS) | One schema per company | One database (Neon project) per company |
| --- | --- | --- | --- |
| **How it works** | All rows are in the same tables. Each row has an `org_id`, and Postgres hides other companies' rows | Each company has its own copy of the tables, in one database | Each company has its own database |
| **Isolation** | Good, if RLS is forced on every table and the server always sets the right company | Better: separate tables. But a query sent to the wrong schema still reads the wrong company | Strongest: separate data, computers and passwords. The server must still pick the right one |
| **Cost** | Lowest: one database for everybody | Low to run, but more work to manage | Highest at scale. On Neon an idle project costs little, because it sleeps |
| **Migrations** | Run once | Run once per company | Run once per company, so a script must reach them all |
| **Noisy neighbours** | One busy company can slow the others | The same problem: they share one computer | None in the database. They still share the Worker |
| **Backups** | Restoring one company is hard: the backup holds everybody. You restore a copy, then move that company's rows back | Easier to export one company, but a restore to an earlier time covers everybody | Easy: restore one company and touch nobody else |
| **Compliance** | Hard for a client who demands separate storage, or another region | Usually not enough for "our own database" | Best fit: own region, own access rules, simple to delete |
| **Good for** | Many small companies | A few companies, and a team that knows this model | A large client who pays for it or must have it |

## 2. Decision

- **Shared tier, the default:** shared tables with forced RLS, on the step 11 branches of the `learn-mcp-3` Neon project. (`learn-mcp`, used by steps 05 to 07, and `learn-mcp-2`, used by steps 08 to 10, are both full at 10 of 10 branches.)
- **Enterprise tier:** a dedicated database in its own Neon project, `learn-mcp-enterprise`, also on step 11 branches.
- **Schema per company: not used.** It repeats every migration, yet companies still share one computer and one restore. Neon also advises against it for most products.

**Why not a project for everybody?** Neon itself recommends one project per customer where possible. We chose shared tables for small companies because:

- one migration reaches all of them;
- a new sign-up needs no new database;
- free plans have limits: 100 Neon projects, and only 10 Hyperdrive configs per Cloudflare account. Each dedicated database needs its own config, and other steps use some of the 10.

**Why a separate project, and not a second database in `learn-mcp-3`?** A separate project has its own compute, storage and restore.

**When does a company move to enterprise?** Only for a written reason: its contract, compliance, its own backups, or traffic that slows others.

### Limits to be honest about

- The Neon Free plan restores only up to the last 6 hours. Compliance reports (such as SOC 2), HIPAA and IP allow lists need Neon's Scale plan. This setup shows the design. It is not compliant by itself.
- The migrations also add the demo company's sample rows, so the enterprise database will hold them too. RLS hides them, but a real client's database should not have them.
- RLS trusts the company the server sets. If the server sets the wrong one, RLS can't notice. So only one place in the code may set it.

## 3. How a request finds its data

1. The user picks a company when they connect. The company is sealed in the token as `org_id`.
2. On every `/mcp` request the server checks the token. Then it reads the user's **current** membership and role from D1, and the company's tier.
3. This makes one **tenant context**: `{ orgId, userId, role, tier }`, plus a `requestId` the server makes for the logs (`src/tenant/context.ts`).
4. The **tenant router** (`src/tenant/router.ts`) picks the database from the tier and binding.
5. It opens one transaction and sets the company for that transaction only.
6. The tool runs its query. It doesn't know which tier it is on.

**The `tenants` table** (`org_id`, `tier`, `binding`) is in D1, beside the companies and members. The server already reads D1 on every request, and it must know the tier before it can choose a Neon database.

Rules for the router:

- No row in `tenants` means shared tier, so a new sign-up works at once.
- If an enterprise company's binding is missing or wrong, the call **fails**. It never falls back to the shared database.
- `binding` holds only a name, such as `HYPERDRIVE_ENTERPRISE`. Never a connection string.
- The enterprise database gets the same migrations, the same RLS and the same weak role. The company is set there too.
- A dedicated database belongs to one company. D1 refuses a second company with the same binding.
- Changing a company's tier does **not** move its data. Set the tier before the company has any orders.

## 4. Every place that touches company data

**Now** is the code of step 11, which starts as a copy of step 10. **Plan** is what a later change must keep to. Every tool refuses an input it doesn't know, such as `org_id`.

### Tools

Every tool that writes first calls `writeLimit(ctx, ...)`: at most 20 write calls per user in any 60 seconds, counted in the user's own `UserState` object. So one user's calls never use up the places of a colleague or of another company.

| Tool | Data | Now | Plan |
| --- | --- | --- | --- |
| `describe_schema`, `get_sales_summary`, `list_orders`, `answer_business_question`, `compare_designs` | Sales rows in Neon, read only | `forTenant` asks the router for the database, then sets the company for one transaction. `get_sales_summary` and `list_orders` also return the company's own currency, read as `get_company_settings` does | No change |
| `show_order_form` | Product names and prices, and customer names, in Neon, read only | `forTenant`, as above. Up to 100 of each. A customer's email is given only when two customers of the company share a name | No change |
| `create_order` | Sales rows in Neon, writes | `forTenant` with `write: true`, through the router. Members may create orders. The order form saves with this same tool, so it gets the same checks | No change |
| `add_to_draft`, `view_draft`, `clear_draft` | The user's own draft in their `UserState` object | `userState(ctx)` names the object from the verified company and user. No tool takes a user, company or draft ID | No change |
| `submit_draft` | The draft, then sales rows in Neon, writes | `createOrder` through `forTenant`, as `create_order` does. The draft's ID is saved on the order, and it is looked up together with the company, so one draft becomes one order at most | No change |
| `search_sales_policy`, `find_products` | Policy rules, product descriptions and their embeddings in Neon, read only | The question becomes an embedding first. Then `forTenant` searches the company's own rows: the query filters on `org_id`, and RLS filters again. Below the threshold they return nothing | No change |
| `add_policy_document` | Policy documents and passages in Neon, writes | Admin only, checked before any AI is used. `forTenant` with `write: true` replaces the company's own document in one transaction | No change |
| `list_company_members` | Names and emails in D1 | Company and role from the tenant context, admin only. D1 has no RLS, so the `WHERE` is the only guard, and it has its own test | No change |
| `list_my_companies` | The user's companies in D1 | Filters on the user from the token, not the company. It can't switch company: it says to reconnect | No change |
| `get_company_settings`, `update_company_settings` | Settings in Neon, cached in KV | `forTenant` through the router, and `tenantKey` for the cache. Update is admin only and clears the cache | No change |
| `get_company_playbook`, `update_company_playbook` | The playbook in Neon | `forTenant` through the router, with no copy in KV. Update is admin only, with tight limits on every text | No change |
| `invite_member`, `remove_member` | Members, invitations, tokens and sessions in D1 | Admin only. The company comes from the tenant context, and every `where` names it. People are named by email, because no tool may take a user ID | No change |

### Resources, skills and prompts

The server has no prompts. Its resources are the widget pages and the skills' files.

The widget pages, such as `ui://stockroom/orders-table/v1.html`:

- A page is an empty frame. It holds no company's data, and every company gets the same bytes.
- The data comes from the tool result. When a widget needs more, it calls the tool again through the chat app, with the user's own token. So the company, membership and role are checked again on every click.
- A widget has no company to send, and a tool refuses one if it is added.

The skills (`src/skills/source.ts`), served through `skills/list`, `skills/get` and `resources/read`:

- `monthly-sales-review` is the same for every company and holds no company's data. It only names tools, and each tool checks the company itself.
- A skill's address names no company. An address with a company in it is unknown, like any other wrong address.
- `company-playbook` is made for the caller's company on every request, from its own row through `forTenant`. A company without a playbook gets the same answer as for a made-up skill.
- An admin types the playbook and a model reads it. So its texts are short, on one line and free of hidden characters, and they appear only as JSON in a block marked as data. None of it goes in the name or description, which an app reads before anybody approves the skill. This lowers the risk of a hidden instruction but can't remove it. What really limits the harm is that every tool checks the caller's own role.
- Every answer is marked `cacheScope: "private"`, because the list differs per company and one rule covers it all.

The cross-tenant tests fail when any other resource, skill or prompt is added without attacks on it. Any added later gets the same tenant context with `requireTenant(ctx)` (a test proves it), and may not take a company from its URI or arguments. An answer that depends on the caller is marked `cacheScope: "private"`.

### Storage and caches

| Place | Now | Plan |
| --- | --- | --- |
| Neon, shared | 13 tables with forced RLS, reached only through the router and its Hyperdrive config | No change |
| Neon, enterprise | Its own project and Hyperdrive binding, with the same 13 tables and RLS. Reached only through the router | No change |
| Embeddings | On the same row as their company and text, so RLS covers them too. They can give away what a text is about, so they are treated like the text itself | The same for any new embedding |
| Vector index | One index per database holds every company's passages. See the limit below | No change |
| Workers AI | Gets the text of questions, policy rules and product descriptions, to make the embeddings. It gets no company or user ID from this server | Tell clients that this text leaves the database |
| Hyperdrive cache | Off | Off for every config |
| Workers KV (`TENANT_CACHE`) | A copy of each company's settings, under `org:<orgId>:settings` from `tenantKey`. Deleted on update, and gone after 5 minutes. If KV fails, the server reads Neon | Every new key from `tenantKey` too |
| Durable Objects (`UserState`) | One object per user per company, named `org:<orgId>:user:<userId>` by `tenantObjectName` from the verified token. It holds the user's draft order: a customer, products and quantities. It also holds the times of their last 20 write calls. There is no row-level security here, so the name is the only guard, and only `src/tenant/user-state.ts` makes it. An alarm deletes a draft 24 hours after the last change or submit. See the limit below | No change |
| D1 sign-in data | Every query filters on the user or the company. Includes the `tenants` table | The same |
| Worker memory | Holds no company data | Must stay so |

### The shared vector index

The index finds the nearest passages of **all** companies in the database, and Postgres drops the other companies' rows afterwards. This leaks nothing, but a small company could get too few results, or none. In a test with 5,992 made-up passages, forcing the index gave a company with 12 passages 0 results instead of 3.

So `forTenant` sets `hnsw.iterative_scan = strict_order`: the index keeps looking until there are enough. `test/vector-index.test.ts` proves it. Postgres also prefers the exact search for small companies, and then this can't happen.

### Limit: drafts are outside the company's database

A draft order is kept in Cloudflare, also for an enterprise company with its own database. It reaches that database only when it is submitted. Tell a client whose contract says where their data may be.

A removed member can't reach their draft, because every request checks membership first. The alarm deletes the draft itself, at most 24 hours after its last change or submit.

### Logs

| Place | Now | Plan |
| --- | --- | --- |
| Tool, skill and cache errors (`src/tools/errors.ts`, `src/skills/source.ts`, `src/tenant/settings.ts`) | `orgId`, `requestId`, tool or skill name (or cache action) and error code, so a problem can be traced to a company | No change |
| Connection errors (`src/db/client.ts`) | The binding's name and error code | No change |

Never logged: rows, questions, policy or playbook text, SQL, tokens, emails or connection strings.

### Other places

| Place | Now | Plan |
| --- | --- | --- |
| Token check (`src/index.ts`, `src/tenant/context.ts`) | Reads membership, role and tier in D1 on every request | No change |
| Sign-in pages and `/api/auth/*` | Better Auth checks the browser session. A new token is only made for a company the user is in right now. `/accept-invitation` lets a person join (section 5). Deleting a company from a browser is turned off, because its rows in Neon would stay behind | No change |
| Page cursor of `list_orders` | Holds a date, an order number and a filter check, but no company | No change needed: used by another company, it only marks a place in that company's own list. Tests prove it on both tiers |
| Error messages | The same "not found" for missing and for another company's data | Keep. Tested on both tiers |
| Scripts (migrate, seed) | Run by hand as the owner. `npm run db:migrate:all` migrates every tenant database; seeding is one database at a time | No change |
| Scripts (`embed`, `eval:retrieval`) | Run by hand as the Worker's weak role, with the company set, so RLS applies to them too. Their Workers AI token is in a git-ignored file | No change |
| Queues, Workflows, tasks, events | Not used yet. The type is ready (`src/tenant/envelope.ts`) | Later steps carry a `TenantEnvelope` and check membership again before each action |

## 5. Members and invitations

- **Inviting:** an admin calls `invite_member` and sends the link to the person. The link works for 7 days. Inviting the same address again renews the same link.
- **Joining:** the person opens the link, signs in and accepts. Better Auth refuses a different email, an unverified email, and an old or used link.
- **Removing:** `remove_member` deletes the membership first. The server reads membership on every request, so the person's next call gets a 403. It then deletes their tokens for this company and any open invitation. An admin can't remove themselves, so a company keeps an admin.

### Limit: the server sends no email

An invitation is accepted only for a signed-in user whose **verified** email matches it. But this server sends no email, so nobody can verify an address by themselves. Until it does:

1. The admin sends the invitation link themselves.
2. The person opens the link and creates an account.
3. Stockroom's operator confirms, another way (such as a phone call), that the person owns the address **and** that they created this account.
4. The operator marks the email as verified in D1. Then the person opens the link again.

Step 3 matters because anyone can sign up with any address. Marking an account as verified without asking could let a stranger into a company. Before real clients use this, add a service that sends verification emails.

### Limit: the settings cache

KV can keep an old value in another region for a short time after a change. Neon always has the true value. Nothing that must be exact, such as a payment, may rely on the cached copy.

## 6. Rules for all new code

1. The company comes only from the verified token. No tool takes a company ID or user ID as input.
2. Only the tenant module builds the context, and only the router picks a business database. `scripts/boundaries.test.ts` fails if a tool mentions a tier or a binding.
3. Every business table has `org_id` in its keys, and forced RLS.
4. Every query also filters on `org_id`. Two guards are better than one.
5. Every stored name starts with the company, through the helpers.
6. If the company or its database is unclear, the call fails. It never guesses.

## 7. Test results (from step 08)

These are step 08's results, from 2026-12-28, when **all 453 tests passed**. Step 11 replaces them with its own.

**On the live server,** the same questions in Claude (shared company) and ChatGPT (enterprise company) gave each company its own rule: 15% and 5% as the largest discount without approval. A read-only check of both live databases found none of either company's orders, rules or products in the other's database.

The live enterprise database also holds the step 07 enterprise company, because its branch was copied from step 07's. Row-level security hides it. A real client's dedicated database should hold only that client.

| What | Where | Result |
| --- | --- | --- |
| Every tool attacked in both directions: shared company against enterprise, and the other way round | `test/tenancy/` | Nothing of the other company |
| The same tools with the company filter removed from every query | `test/tenancy/` | RLS alone still keeps them apart |
| The same tools with RLS skipped | `test/queries/` | The filters alone still keep them apart |
| A search where another company's passage or product is the closest match | `test/search.test.ts` | Never returned |
| A document replaced while another company has one of the same name | `test/two-companies.ts` | The other company's is unchanged |
| A small company searching through the shared vector index | `test/vector-index.test.ts` | Gets all its results |

Each of these mistakes was planted once, and a test failed each time: RLS off on the passages, no company filter in the policy search, no threshold, no admin check, and no company filter when deleting old rules.

### Not built: single sign-on (SSO)

Instruction 6 is optional and was **skipped**. Everybody signs in with an email and password, enterprise companies too. If SSO is added later, each provider must be linked to one company, and it needs its own tests here.

## Sources

- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy) and [Neon plans](https://neon.com/docs/introduction/plans)
- [Hyperdrive limits](https://developers.cloudflare.com/hyperdrive/platform/limits/)
- Book lessons [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/) and [19.10](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/where-the-guarantee-stops/)

- Book lessons [19.13](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/retrieval-from-zero/) and [19.14](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/embeddings-and-pgvector-in-depth/), and [pgvector: iterative index scans](https://github.com/pgvector/pgvector#iterative-index-scans)

Limits and prices were checked on 2026-12-24 and can change.
