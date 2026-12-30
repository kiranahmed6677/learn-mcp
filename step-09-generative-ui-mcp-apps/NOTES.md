Live server: https://learn-mcp-step-09.kiranahmed-dev.workers.dev/mcp

# Step 09 notes: Generative UI with MCP Apps

- **Route:** TODO: keep one of Semester edition / On my own / FDE Hackathon
- **Hours:** in class TODO · at home TODO · total TODO

The server now shows its answers as screens inside the chat: an orders table, a sales chart and an order form. The model picks the screen from what the user asks.

Step 09 has its own Worker, D1 sign-in database, KV namespace, two Hyperdrive configs and Neon branches, so steps 05 to 08 stay live while they are graded.

## What I built, and why

Long text tables are hard to read in a chat. A manager can see 12 months at once in a chart, and spot the best and worst month quickly.

| Screen | Tool that opens it | What it is for |
| --- | --- | --- |
| Orders table | `list_orders` | Finding and going through single orders, with Next and Back |
| Sales chart | `get_sales_summary` | Comparing months, products or customers |
| Order form | `show_order_form` (new) | Entering, checking and saving a new order |

How a screen works:

1. The model calls a tool, and the tool names a page, such as `ui://stockroom/orders-table/v1.html`.
2. The app gets that page from our server and shows it in a locked frame.
3. The app hands the tool's result to the page, and React draws it.
4. When the page needs more, it asks the app to call a tool. That is a normal `/mcp` request with the user's token.

An app that can't show screens still gets the text answer.

## My decisions

- **The sales chart matters most,** because a long text list is hard to compare.
- **The chart gets only the monthly totals,** 12 by default, not the orders. The payload stays small, and SQL does the adding up inside the company's own data.
- **The order form has its own tool.** If it were attached to `create_order`, it would appear after the order was already saved.
- **The form never sends a price.** It sends the product and quantity, and the server takes the price from the catalog.
- **Only the MCP Apps standard** (`@modelcontextprotocol/ext-apps`), with nothing specific to Claude or ChatGPT, so the same pages work in both.
- **Wrangler and `wrangler.jsonc`,** not `cf`.

## Tenant isolation

- The pages hold no data and are the same for every company. Data comes only from tool results.
- A widget never sends a company. The server takes it from the token and checks membership in D1 again on every call.
- Tests check that an added `org_id` is refused, and that a removed member's **Next** button gets 403.
- After loading the sample data, I had all 12 company tables in both live databases counted. Neither company had a row in the other's database.

[TENANCY.md](TENANCY.md) has the full list.

## How to run and test it

All commands run inside `step-09-generative-ui-mcp-apps/`.

| What | Command |
| --- | --- |
| Install | `npm install` |
| Build the three pages | `npm run build:widgets` |
| See the pages with made-up data | `npm run preview:widgets` |
| Type-check | `npm run typecheck` |
| Test everything | `npm test` |
| Run locally | `npm run dev` |
| Build and deploy | `npm run deploy` |

## Test results

**In the apps,** on the live server, on 30 December 2026:

| Question | Claude, shared company | ChatGPT, enterprise company |
| --- | --- | --- |
| Show me the orders from March 2026. | Orders table (`claude.png`) | Orders table (`chatgpt.png`) |
| Which month was our worst? | Sales chart, January 2026 lowest (`claude-chart.png`) | Not recorded |
| Al-Noor Mart just phoned, they want 3 Sugar 5kg. | Order form, already filled in (`claude-form.png`) | Not recorded |
| How many days does a customer have to return something? | 14 days (`returns.md`, line 3) | 7 days (`returns.md`, line 3) |

Both companies have the same sample orders, so the tables look alike. The returns answer shows that each app is in its own company.

**Without signing in,** the live server answered 401 to a call with no token, a call with a made-up token, and a request for a widget page.

**Automated:** all 504 tests passed, but not in one single run (see the problems below). The type checks pass.

**Not tested in the apps yet:** saving an order, the Next button, light mode, phone width, error views, and the other eight questions in [evals/screen-choice.json](evals/screen-choice.json). Light and dark, phone width and errors were checked only in the local preview, with made-up data.

## Problems we hit and how we fixed them

- **Two tools wanted the same question.** `answer_business_question` said to use it whenever the user asks how sales are doing, so it competed with the chart. Its description now covers only narrower questions, such as the slowest products.
- **On a phone, the order total was pushed off the screen.** On narrow screens, the date and the number of products now sit under their neighbours.
- **A slow test run had 43 failures.** The errors we saw were timeouts and dropped database connections, while everything ran slowly. We ran the 13 affected files again, and one test still failed: ten orders saved at the same moment, where the database cancelled one that took too long. That file then passed three times in a row.
- **Two older isolation tests failed** when the tools began to return the currency, because they compare the whole answer. We added the new field to what they expect.

**Known limit:** if a chat is closed and opened again after saving, the form may look unsaved, and the same order could be saved twice. A full fix needs a one-time key that the server checks.

## Practice

Practice: TODO (your answers, before you open the key)

## Reflection

I learned how MCP Apps let one tool return a real React screen, a table, a chart or a form, that works inside both Claude and ChatGPT.
The hardest part was keeping the page safe: it holds no data and sends no company, so every click goes back through the server, which checks the token, the role and the company again.
Next I want to learn how to let the model build screens from approved parts, as step 19 teaches.
