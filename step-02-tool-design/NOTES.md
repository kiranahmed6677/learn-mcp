# Step 02 notes

**Live MCP URL:** https://learn-mcp-step-02.kiranahmed-dev.workers.dev/mcp

A notes server for Stockroom with four tools: `list_notes`, `get_note`, `create_note` and `delete_note`. The notes are stored in Workers KV (binding `NOTES`), never in the Worker's memory, because any copy of the Worker may answer the next call. Why the tools are designed the way they are, compared with a deliberately bad version, is in [TOOL-DESIGN-COMPARISON.md](TOOL-DESIGN-COMPARISON.md).

## Run locally

```powershell
npm install
npm run dev
```

The server listens at http://localhost:8787/mcp, using a local KV store. Connect the MCP Inspector to that URL (Streamable HTTP) to list and call the tools.

## Test

```powershell
npm run typecheck
npm test
```

The 21 tests run in the Workers runtime, in both protocol versions (2026-07-28 and 2025-11-25). They check:
- the full create, read, list and delete cycle
- clear errors for invalid input and for missing notes
- that the server lists exactly the four notes tools
- that 20 concurrent `create_note` calls each get back only their own note

## Deploy

```powershell
npm run deploy
```

This publishes the Worker `learn-mcp-step-02` to the live URL above, with its own KV namespace (`learn-mcp-step-02-notes`).

## Tool selection results

Tested on the live server, with prompts written the way a user would ask, never naming a tool.

**Claude**

| Prompt | What happened |
|---|---|
| "Jot down that Ali Traders wants a quote..." | Picked `create_note` ✅ |
| "Remember that our supplier Hamid & Sons is raising prices..." | Answered by Claude's built-in memory, not `create_note` ❌ |
| "What exactly did I say about Ali Traders?" | Answered by Claude's built-in memory, not my notes tools ❌ |
| "Look up what I wrote down about Ali Traders in my saved notes" | Picked `list_notes`, then `get_note` ✅ |
| "The Ali Traders quote is done now, get rid of that note" | Picked `delete_note` ✅, but Claude didn't ask for approval because the chat was in Auto mode |

The two memory results stayed the same after I rewrote the start of the descriptions in users' words, and after I switched Tool access from "Load tools when needed" to "Tools already loaded". So "remember" and "what did I say" go to Claude's own memory, whatever the tool descriptions say. A prompt that mentions "saved notes" or "wrote down" reaches my tools.

The delete result shows that `destructiveHint` is only a hint. The host decides whether to ask, and in Auto mode Claude didn't ask. A real confirmation needs the server itself to ask (elicitation, step 16).

**ChatGPT**

| Prompt | What happened |
|---|---|
| "Jot down that Karachi Foods wants a price list on Friday..." | Picked `create_note` ✅ |

## Screenshots

- `claude.png`: `create_note` picked in Claude for "Jot down that Ali Traders wants a quote..."
- `claude-lookup.png`: `list_notes` then `get_note` for "Look up what I wrote down about Ali Traders in my saved notes"
- `claude-delete.png`: `delete_note` running in Auto mode without asking for approval
- `chatgpt.png`: `create_note` picked in ChatGPT for "Jot down that Karachi Foods wants a price list on Friday..."

## Reflection

1. What I learned: The model only sees a tool's name, description and schema, so good tool design is the real interface of an MCP server. Clear descriptions, tight schemas, annotations and recoverable errors made the model pick my notes tools correctly.
2. What was hard: In Claude, words like "remember" and "what did I say" went to Claude's built-in memory instead of my notes tools. I rewrote the descriptions in users' words and tested different settings, and found that asking about "my saved notes" picked the right tools.
3. What I will learn next: I want to learn how to add real confirmation before deleting, and how resources and prompts work in Step 03.



