# Step 00: Readiness check notes

## My tool versions

- node v26.8.1
- npm 11.19.0
- git 2.55.0
- wrangler 4.172.1

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| Git and GitHub | Yes | Fork, clone, commit, tag and push in GitHub Desktop. |
| The terminal | Yes | A new terminal window doesn't show `STOCKROOM_ENV` because an environment variable only lives in the session where it was set. |
| Reading TypeScript | Yes | `quantity` 2.5 fails `.int()`, so it returns `ok: false` with the "sku and a positive whole quantity are required" message and never calls `fetch`. `await` waits for `fetch`'s Promise to resolve. A 404 returns `ok: false` with "Stock service answered 404". |
| HTTP, JSON and APIs | Yes | Status 200, `content-type: application/json; charset=utf-8`, `default_branch` "main". A missing repo would give 404. |
| SQL basics | Yes | The result is one row: Karachi Foods, 500. Lahore Traders drops out because its only order (50) fails `WHERE total > 100`. |
| Keeping secrets safe | Yes | `.gitignore` ignores `.dev.vars` and `.dev.vars.*` but keeps `.dev.vars.example`. Locally `NEON_URL` comes from `.dev.vars`, in production from `npx wrangler secret put NEON_URL`. If a key is pushed, revoke and rotate it first. |
| Working with Claude in a Claude project | Yes | Code tab, local folder, plan mode, I approved each permission, and the build-mcp-server skill said remote server over Streamable HTTP. |

## Reflection
1. What I learned: I learned how to fork and clone a repo with GitHub Desktop, check my tools in the terminal, and work with Claude Code in plan mode where I approve every command.
2. What was hard: At first Claude Code opened an old learn-mcp folder from my Desktop, so it could not find the skills. I checked the folder path, opened the correct one in Documents\GitHub, and then everything worked.
3. What I will learn next: I want to get better at reading TypeScript code and understand how an MCP server works before I build one in Step 01.




