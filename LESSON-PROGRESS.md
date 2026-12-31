# Lesson progress

A bookmark for the teacher. It isn't graded and doesn't replace `NOTES.md`.

- **Step:** 10, Skills over MCP (`step-10-skills-over-mcp`)
- **Finished:** instructions 1 to 6 (all six moves between tools and skills made): both skills are served, with `get_company_playbook` and the admin-only `update_company_playbook`. Migration 0012 is on both dev branches, not on the live ones. Not deployed, and not yet seen in the MCP Inspector (Part 7A)
- **Next task:** instruction 7. First 7A on this computer: retrieval check, MCP Inspector, `evals/skill-choice.json`. Then 7B, live: ask before each step. In ChatGPT, test that "make me a sales report" still opens the chart
- **At deploy time:** migration 0012 on both live Neon branches, and the live D1 is empty: it needs the sign-in tables, a secret, sign-up, both companies, sample data, policies and embeddings
- **Uses** `wrangler` and `wrangler.jsonc`, by the learner's choice
- **Tests:** all 578 pass, but "ten orders at the same moment" can hit the 5-second limit when everything is slow
- **Before step 11:** `learn-mcp-2` is full (10 of 10 branches), and Hyperdrive is at 9 of 10
- **Left from step 09:** `NOTES.md` still has TODOs for route, hours and practice. Its app checks not done: chart and form in ChatGPT, Next, and saving an order
- **Check again later:** why the order form opens with its own tool and not with `create_order`. Also: what stops a hidden instruction when the caller is an admin (only asking first and the app's approval, until step 16)
