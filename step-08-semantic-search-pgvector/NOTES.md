Live server: https://learn-mcp-step-08.kiranahmed-dev.workers.dev/mcp

# Step 08 notes: search by meaning with pgvector

- **Route:** TODO: keep one of Semester edition / On my own / FDE Hackathon
- **Hours:** in class TODO · at home TODO · total TODO

Defence video: TODO: add the link

The server now answers questions from each company's own policies, even when the question uses other words than the policy. It cites the document and line, or says that the policies don't cover it.

Step 08 has its own Worker, D1 sign-in database, KV namespace, two Hyperdrive configs and Neon branches, so steps 05 to 07 stay live while they are graded.

## What I built, and why

People don't ask in the policy's own words: "take something off the price" means "discount". A search for the same words misses the rule, and an AI that answers from memory can promise something the company doesn't allow. So the server searches by meaning, shows its source, and says so when nothing fits.

- **`search_sales_policy`:** finds up to three rules by meaning, each with its document and line.
- **`find_products`:** finds products by what they are for, or by an exact product code.
- **`add_policy_document`:** admins add or replace a policy. All of it is saved, or nothing.
- **Embeddings** from `bge-m3` on Workers AI: 1,024 numbers for each rule, saved on the same row as the rule and its company.
- **A question set** (`evals/retrieval.json`) that measures the search, also in GitHub Actions.

## How to run and test it

All commands run inside `step-08-semantic-search-pgvector/`. This step uses Wrangler and `wrangler.jsonc`.

| Neon project and branch | Used for | Git-ignored file with its connection strings |
| --- | --- | --- |
| `learn-mcp-2`, `step-08` | Live, shared companies | `.dev.vars.step08` |
| `learn-mcp-2`, `step-08-dev` | Local work, shared companies | `.dev.vars.dev` |
| `learn-mcp-2`, `step-08-test` | Test runs, in throwaway databases | `.dev.vars.test` |
| `learn-mcp-enterprise`, `step-08` | Live, the enterprise company | `.dev.vars.enterprise` |
| `learn-mcp-enterprise`, `step-08-dev` | Local work, the enterprise company | `.dev.vars.enterprise-dev` |

| What | Command |
| --- | --- |
| Install | `npm install` |
| Type-check | `npm run typecheck` |
| Test everything | `npm test` |
| Run locally (it calls the real Workers AI) | `npm run dev` |
| Load the policies and embeddings of the two demo companies | `npm run embed -- dev` |
| The same for live companies | `npm run embed -- live --shared <org-id> --enterprise <org-id>` |
| Measure the search with the real model | `npm run eval:retrieval` |
| Measure it as GitHub does, with the stand-in embedder | `npm run eval:retrieval -- test` |
| Compare search by words with search by meaning | `npm run eval:retrieval -- codes` |

`npm run embed` and the real measurement need a Workers AI token in `.dev.vars.workers-ai` (copy it from the `.example` file).

## How to deploy it

In this order:

1. **Migrate both live Neon databases:** `npm run db:migrate:all -- live`
2. **Set the connector's password** in both: `npm run db:connector-password -- .dev.vars.step08`, then the same with `.dev.vars.enterprise`
3. **Create two Hyperdrive configs with caching off,** `learn-mcp-step-08` and `learn-mcp-step-08-enterprise`, with `npx wrangler hyperdrive create`. Put their IDs in `wrangler.jsonc`.
4. **Create the live sign-in tables:** `npx wrangler d1 migrations apply learn-mcp-step-08-auth --remote`
5. **Set the only secret:** `npx wrangler secret put BETTER_AUTH_SECRET`
6. **Deploy:** `npm run deploy`
7. **Sign up** with two accounts. Then add the enterprise company's row to `tenants` in D1, **before** it has any orders.
8. **Add the sample products and orders:** `node --env-file=.dev.vars.step08 scripts/seed-company.ts <org-id>`, and with `.dev.vars.enterprise` for the enterprise company
9. **Load the policies and embeddings:** `npm run embed -- live --shared <org-id> --enterprise <org-id>`

The deployed server needs no Workers AI token: it uses its `AI` binding.

## Retrieval results

Measured on 2026-12-28 with the real model: 12 questions, 6 per company.

| Measure | Result |
| --- | --- |
| Expected rule in the top three | **9 of 10** |
| Abstained correctly | **1 of 2** |
| Threshold I chose | **0.5** |

**Why 0.5?** About 0.555 would abstain on both off-topic questions, but it would hide the damaged-goods rule (similarity 0.511), which the policies do have. Twelve questions is a small set, so this is a good start and not a final answer.

**What still fails:**

- "Someone is buying from us for the first time. Can I make it cheaper for them?" finds the rule about paying in advance, not the one about first-order discounts.
- "How many holidays do our employees get each year?" should abstain, but the rule about paying within 45 days scores 0.550.

I kept both questions. Changing them to get a better score would make the measurement worthless.

**GitHub Actions** runs the same questions with a stand-in embedder, so it needs no Workers AI and no secrets (baseline: 7 of 10 found, 2 of 2 abstained). It proves that the parts work together, not how good the search is.

**Product codes:** search by words found 3 of 3, and search by meaning found 2 of 3. So `find_products` also matches exact codes.

## The vector index and cost

`EXPLAIN` on 5,992 made-up passages:

| The company's passages | Without the index | With it | What Postgres chose |
| --- | --- | --- | --- |
| 12 | 0.3 ms | 0.2 ms | Exact search |
| 600 | 4.7 ms | 4.6 ms | Exact search |
| 3,000 | 25.3 ms | 0.4 ms | The vector index |

At my real size (12 rules per company) the index isn't used. In this test it started to matter somewhere between 600 and 3,000 passages.

For each 1,000 passages: about **14 MB** of storage (6 MB table, 8 MB index), and about **43 neurons** at an estimated 40 tokens each. 10,000 neurons a day are free.

## My decisions

- **Passages stay in Neon,** beside the other business data. The same row-level security covers them, and there is no second database to protect.
- **One rule is one passage,** so a citation points at one line.
- **The company never comes from the model.** It comes from the verified token, as for every other tool.
- **The question is embedded before the transaction opens,** so no database connection waits for the AI.
- **The model's name is saved with every embedding.** Numbers from two models can't be compared, so a search refuses to mix them.
- **Exact codes were added only after measuring** that they helped.
- **`hnsw.iterative_scan` is on.** All companies in a database share one vector index. Without this setting, a small company got 0 results instead of 3 in a test that forced the index.

## Test results

**Automated:** 453 tests pass, on my computer and against a temporary database in GitHub Actions.

**Tenant isolation:** no search returns another company's rule or product, even when it is the closest match. [TENANCY.md](TENANCY.md), section 7, has the list and the planted bugs.

**On the live server,** with the same six questions in both apps:

| Question | Claude, shared company | ChatGPT, enterprise company |
| --- | --- | --- |
| Most I can take off without asking? | 15% (`discounts.md`, line 3) | 5% (`discounts.md`, line 3) |
| The box is opened. Can they send it back? | No, unless it arrived damaged (`returns.md`, line 4) | Only if faulty (`returns.md`, line 4) |
| Where can visitors park? | Not covered by the policies | Not covered by the policies |
| Something to print shipping stickers? | Thermal Label Printer | Thermal Label Printer |
| Anything to keep vaccines cold? | Nothing in the catalog | Nothing in the catalog |
| What does LDT-2050 cost? | Laundry Detergent 2kg, with its price | Laundry Detergent 2kg, with its price |

| Screenshot | Shows |
| --- | --- |
| `claude.png` | The shared company: 15%, citing `discounts.md`, line 3, and no answer on visitor parking |
| `chatgpt.png` | The enterprise company: 5%, citing `discounts.md`, line 3, and no answer on visitor parking |

## Problems we hit and how we fixed them

- **The GitHub check failed because its database owner was a superuser.** A superuser may do everything, so the test that nobody may `TRUNCATE` a table failed. The workflow now makes an owner with the same rights as Neon's.
- **Then it failed again, because that owner could not turn on pgvector.** Neon allows it, but standard Postgres doesn't. The superuser now adds pgvector to the template that new databases are copied from.
- **Search by meaning missed a product code.** `LDT-2050` scored 0.495, just under the threshold. An exact code match fixed it.

## Practice

Practice: TODO (your answers, before you open the key)

## Reflection

I learned how embeddings and pgvector let a server find a policy by meaning, cite the exact line, and abstain when nothing is close enough.
The hardest part was the GitHub CI failing twice because its Postgres owner was not like Neon's; reading the failed step's log with Claude showed the cause each time.
Next I want to learn how to grow the question set and tune the threshold as real policies are added.
