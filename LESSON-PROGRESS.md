# Lesson progress

A bookmark for the teacher. It isn't graded and doesn't replace `NOTES.md`.

- **Step:** 10, Skills over MCP (`step-10-skills-over-mcp`)
- **Finished:** instructions 1 to 6, and 7A: both skills pass the MCP Inspector 2.21.0 check (`--cli --method skills/list --verify`) on the local server as two companies, the retrieval check is not worse, and `evals/skill-choice.json` is written. Migration 0012 is on both dev and both live branches, and the live D1 has its tables. Deployed on 2026-12-31 with its own secret: https://learn-mcp-step-10.kiranahmed-dev.workers.dev/mcp
- **Next task:** the learner checks and commits `NOTES.md` and the three screenshots. Then "Talk it through with your teacher", the practice page, reflection, route and hours, and the defence video (milestone 3). Not tried: Claude Code, the approval prompt, a new approval after a playbook change
- **Live companies:** A "Shared Admin's company" (Claude, shared), B "Enterprise Admin's company" (ChatGPT plugin "Stockroom step 10 B", enterprise). Both have the sample orders, policies and embeddings, settings and a different playbook
- **Uses** `wrangler` and `wrangler.jsonc`, by the learner's choice
- **Tests:** all 581 pass, but "ten orders at the same moment" can hit the 5-second limit when everything is slow
- **Before step 11:** `learn-mcp-2` is full (10 of 10 branches), and Hyperdrive is at 9 of 10
- **Left from step 09:** `NOTES.md` still has TODOs for route, hours and practice. Its app checks not done: chart and form in ChatGPT, Next, and saving an order
- **Check again later:** why the order form opens with its own tool and not with `create_order`. Also: what stops a hidden instruction when the caller is an admin (only asking first and the app's approval, until step 16)
