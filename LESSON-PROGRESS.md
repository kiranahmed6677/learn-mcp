# Lesson progress

A bookmark for the teacher. It isn't graded and doesn't replace `NOTES.md`.

- **Step:** 10, Skills over MCP (`step-10-skills-over-mcp`)
- **Finished:** instructions 1 to 6, and 7A: both skills pass the MCP Inspector 2.21.0 check (`--cli --method skills/list --verify`) on the local server as two companies, the retrieval check is not worse, and `evals/skill-choice.json` is written. Migration 0012 is on both dev branches, not on the live ones. Not deployed
- **Next task:** 7B, live, asking before each step: remote D1 tables, 0012 on the live Neon branches, secret, deploy, sign-up, two companies and their data, two playbooks, then the skill-choice questions in Claude, Claude Code and ChatGPT ("make me a sales report" too)
- **At deploy time:** migration 0012 on both live Neon branches, and the live D1 is empty: it needs the sign-in tables, a secret, sign-up, both companies, sample data, policies and embeddings
- **Uses** `wrangler` and `wrangler.jsonc`, by the learner's choice
- **Tests:** all 581 pass, but "ten orders at the same moment" can hit the 5-second limit when everything is slow
- **Before step 11:** `learn-mcp-2` is full (10 of 10 branches), and Hyperdrive is at 9 of 10
- **Left from step 09:** `NOTES.md` still has TODOs for route, hours and practice. Its app checks not done: chart and form in ChatGPT, Next, and saving an order
- **Check again later:** why the order form opens with its own tool and not with `create_order`. Also: what stops a hidden instruction when the caller is an admin (only asking first and the app's approval, until step 16)
