# Lesson progress

A bookmark for the teacher. It isn't graded and doesn't replace `NOTES.md`.

- **Step:** 10, Skills over MCP (`step-10-skills-over-mcp`)
- **Finished:** instructions 1 to 4: the server now serves the shared `monthly-sales-review` skill (`src/skills/source.ts`), tested with the SDK's own client and cross-tenant attacks. Not deployed, and not yet seen in the MCP Inspector (Part 7A)
- **Next task:** instruction 5, the company playbook: migration 0012, the admin tool, the skill and its tests. The learner says "go" for each part. Open choice: a read-only `get_company_playbook` tool
- **At deploy time:** migration 0012 on both live Neon branches, and the live D1 is empty: it needs the sign-in tables, a secret, sign-up, both companies, sample data, policies and embeddings
- **Uses** `wrangler` and `wrangler.jsonc`, by the learner's choice
- **Tests:** all 504 pass, but "ten orders at the same moment" can hit the 5-second limit when everything is slow
- **Before step 11:** `learn-mcp-2` is full (10 of 10 branches), and Hyperdrive is at 9 of 10
- **Left from step 09:** `NOTES.md` still has TODOs for route, hours and practice. Its app checks not done: chart and form in ChatGPT, Next, and saving an order
- **Check again later:** why the order form opens with its own tool and not with `create_order`
