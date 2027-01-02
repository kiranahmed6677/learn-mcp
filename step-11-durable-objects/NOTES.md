Live server: https://learn-mcp-step-11.kiranahmed2891.workers.dev/mcp

# Step 11 notes: Per-user state with Durable Objects

- **Route:** TODO: keep one of Semester edition / On my own / FDE Hackathon
- **Hours:** in class TODO · at home TODO · total TODO

Defence video: TODO (recorded at the end)

A rep can now build an order over several messages and submit it when it is ready. Each user can also make at most 20 write calls in any 60 seconds.

Step 11 has its own Worker, D1 sign-in database, KV namespace, two Hyperdrive configs and Neon branches, so steps 05 to 10 stay live while they are graded.

## What I built, and why

Both features need state that is exact right now. Workers KV can be up to a minute out of date, and Neon is the wrong place for short-lived drafts and counters. So each user has one Durable Object, `UserState`, in each company.

| Piece | What it does |
| --- | --- |
| `UserState` ([src/state/user-state.ts](src/state/user-state.ts)) | Holds the user's draft order and the times of their last write calls |
| `add_to_draft` | Starts or changes the draft. A quantity is the product's new total, and 0 takes it out |
| `view_draft` | Shows the draft, read only |
| `clear_draft` | Deletes the draft |
| `submit_draft` | Saves the order in Neon with the existing `create_order` logic, then clears the draft |
| Write limit ([src/tools/write-limit.ts](src/tools/write-limit.ts)) | All nine write tools ask it first. A refusal says how many seconds to wait |
| Alarm | Deletes a draft 24 hours after its last change or submit, even if no request comes |

`/mcp` stays stateless (`createMcpHandler`). The object belongs to the user, not to the chat, so the same draft appears in Claude and in ChatGPT. The old `McpAgent` kept one object for each session, so a new chat would have lost the draft.

The draft is small, short-lived state for one user. The finished order is a business record that the whole company searches and adds up, so it goes to Neon.

## My decisions

- **The limit counts any 60 seconds,** not each clock minute. Otherwise 40 calls could pass in two seconds, around the change of the minute.
- **A quantity is the new total,** so the same call sent twice does no harm.
- **The draft's ID is saved on the order in Neon** (`draft_id`, unique in each company). If the connection breaks during a submit, submitting again finds the saved order and never makes a second one.
- **After an unclear submit, the draft is locked** until it is submitted again. A change before that could be lost without a word.
- **Refused calls don't count.** Otherwise a script that keeps trying would lock its user out for good.
- **If the object can't be reached, write tools refuse.** Read tools still work.
- **No prices in the draft.** They are set from the catalog when the order is saved.
- **Wrangler and `wrangler.jsonc`,** not `cf`.

## Tenant isolation

- Every object is named `org:<orgId>:user:<userId>` from the verified token. No tool takes a user, company or draft ID.
- Only [src/tenant/user-state.ts](src/tenant/user-state.ts) can reach an object, and a test checks that.
- The same user in two companies has two objects, with two drafts and two limits.
- The attack tests try the four draft tools from company A against company B, on the shared and the enterprise tier. B's draft doesn't change.
- **Known limit:** a draft is kept in Cloudflare, also for an enterprise company with its own database. [TENANCY.md](TENANCY.md) explains this.

**One draft per user has a price.** Two chats open at the same time change the same draft. In the live test, Claude noticed that the customer had changed and stopped. The server itself doesn't check that the draft is still the one the user last saw, so look at the draft before submitting it.

## How to run and test it

All commands run inside `step-11-durable-objects/`.

| What | Command |
| --- | --- |
| Install | `npm install` |
| Type-check | `npm run typecheck` |
| Test everything | `npm test` |
| Run locally | `npm run dev` |
| Update the dev databases | `npm run db:migrate:all -- dev` |
| Update the live databases | `npm run db:migrate:all -- live` |
| Add sample orders to my own company, live | `node --env-file=.dev.vars.step11 scripts/seed-company.ts <org-id>` |
| Then embed its products and policies | `npm run embed -- live --shared <org-id>` |
| Build and deploy | `npm run deploy` |

## Test results

**In the apps,** on the live server, on 2 January 2027, as the same user in both.

| Test | App | Result | Screenshot |
| --- | --- | --- | --- |
| Build a draft over three messages | Claude | Rice 10, tea 6 (the total, not 4 + 6 = 10), sugar 3 | `claude.png` |
| See the same draft in another app | ChatGPT | The same customer, products and quantities | `chatgpt.png` |
| Submit it | ChatGPT | Saved as SO-1306 for Al-Noor Mart, total 180.20. Afterwards there was no draft | `chatgpt.png` |
| Pass the write limit | Claude | 45 calls in one batch: 20 worked, and call 21 was refused with "Wait 48 second(s)" | `claude.png` |
| One limit for both apps | ChatGPT, right after Claude | Refused from the first call, with "Wait 30 second(s)" | `chatgpt.png` |
| Build and submit in one app | Claude | Rice 5 and tea 2 for Bilal Traders, saved as SO-1307, total 75.30. The 20 sugar left from the limit test was taken out with quantity 0 | `claude-submit.png` |
| Build and submit in one app | ChatGPT | Rice 3 and sugar 4 for Crescent Grocers, saved as SO-1308, total 59.90 | `chatgpt-build.png` |
| Submit a draft without a customer | ChatGPT | Refused, and the draft was kept. After the customer was added, it was saved | `chatgpt-build.png` |
| Use both apps at the same time | Claude and ChatGPT | Both changed the same draft: the customer that Claude had set became Crescent Grocers. Claude noticed, didn't submit, and said so | `claude-submit.png` |

In the live Neon database, SO-1306, SO-1307 and SO-1308 are the only new orders. Each has its own draft's ID, and the quantities and prices match the screenshots.

**Without signing in,** `/mcp` answered 401 in 40 of 40 calls.

**Automated:** all 653 tests passed, in five groups side by side, and the type checks pass. Some of them:

| Test | Result |
| --- | --- |
| 100 calls to one object, all sent before any was answered | Exactly 20 passed |
| The same test with a 5 ms pause added on purpose between reading and saving | All 100 passed, so the tests do notice a broken limit |
| Five submits of one draft at the same moment | One order |
| The order was saved but the answer was lost, then submitted again | The same order, no second one |
| The alarm on a draft of 24 hours, on a younger draft, and run twice (`runDurableObjectAlarm`) | Deletes only the old draft |

**Not tested yet:**

- A real 24-hour wait for the alarm on the live server.
- An enterprise company in the live apps. The automated tests cover both tiers.

## Problems we hit and how we fixed them

- **The Hyperdrive limit.** The first Cloudflare account had 9 of its 10 configs in use, and this step needs 2. We deleted nothing and made a second free Cloudflare account for step 11. A wrangler auth profile is bound to this folder only, so steps 01 to 10 still use the first account.
- **Neon was full.** The project `learn-mcp-2` had 10 of 10 branches, so the shared database of step 11 is in a new project, `learn-mcp-3`. `learn-mcp-enterprise` is now full too, so step 12 needs a plan for it.
- **CSRF error at the wrangler login.** The first login to the second account failed with "No CSRF value available in the session cookie". It worked after logging in to that account on the Cloudflare website first.
- **`find_products` found nothing.** The seed copies products but not their embeddings, and the new Neon project had none. So Claude warned that the order might be refused (`claude.png`). `submit_draft` looks up exact names and would have accepted them. Running `npm run embed` for the company fixed it.
- **Claude said that the draft was "already gone"** when the limit test began (`claude.png`). Nothing was lost: ChatGPT had submitted that draft as SO-1306.
- **Old tests hit the new limit.** Five tests made more than 20 writes as one user. They now clear the count first, and the test helper reports an error when the limit refuses a call by surprise. Otherwise an attack test could pass for the wrong reason.
- **404 errors just after the deploy.** Cloudflare answered "error 1042" for a few seconds while the new address was spreading.
- **No wrangler command lists Durable Object namespaces** in version 4.172.1. `npx wrangler versions view <version-id>` shows the `USER_STATE` binding, and the Cloudflare dashboard shows the namespace.

## Practice

Practice: TODO (your answers, before you open the key)

## Reflection

I learned how a Durable Object gives each user one exact place for a draft and a write limit, named only from the token, while /mcp stays stateless.
The hardest part was the free-plan limits; I moved step 11 to a second Cloudflare account and a new Neon project, and fixed missing product embeddings after the first live test.
Next I want to learn how Queues run slow work in the background in step 12.
