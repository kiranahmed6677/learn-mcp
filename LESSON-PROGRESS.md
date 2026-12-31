# Lesson progress

A bookmark for the teacher. It isn't graded and doesn't replace `NOTES.md`.

- **Step:** 10, Skills over MCP (`step-10-skills-over-mcp`)
- **Finished:** instructions 1 to 3: the copy (committed), the plan, and the text of the shared `monthly-sales-review` skill (`src/skills/v1/`). The server does not serve it yet. Not deployed
- **Next task:** instruction 4, serve the skill with the SDK (`src/skills/source.ts`). Then 5, the company playbook. One part at a time, and the learner says "go" for each. Open choice: a read-only `get_company_playbook` tool
- **At deploy time:** migration 0012 on both live Neon branches, and the live D1 is empty: it needs the sign-in tables, a secret, sign-up, both companies, sample data, policies and embeddings
- **Uses** `wrangler` and `wrangler.jsonc`, by the learner's choice
- **Tests:** all 504 pass, but "ten orders at the same moment" can hit the 5-second limit when everything is slow
- **Before step 11:** `learn-mcp-2` is full (10 of 10 branches), and Hyperdrive is at 9 of 10
- **Left from step 09:** `NOTES.md` still has TODOs for route, hours and practice. Its app checks not done: chart and form in ChatGPT, Next, and saving an order
- **Check again later:** why the order form opens with its own tool and not with `create_order`
