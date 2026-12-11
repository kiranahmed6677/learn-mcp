# Step 01 notes

**Live MCP URL:** https://learn-mcp-step-01.kiranahmed-dev.workers.dev/mcp

A minimal remote MCP server on Cloudflare Workers with two read-only tools: `greet` and `get_time`.

## Run locally

```powershell
npm install
npm run dev
```

The server listens at http://localhost:8787/mcp. Connect the MCP Inspector to that URL (Streamable HTTP) to list and call the tools.

## Test

```powershell
npm run typecheck
npm test
```

The tests run in the Workers runtime and fire 20 concurrent `greet` calls in both protocol versions (2026-07-28 and 2025-11-25), checking that every reply carries only its own caller's name.

## Deploy

```powershell
npm run deploy
```

This publishes the Worker `learn-mcp-step-01` to the live URL above.

## Screenshots

- `claude.png`: the server connected in Claude, calling the tools.
- `chatgpt.png`: the same server connected in ChatGPT.

## Reflection

1. What I learned: I built and deployed my first remote MCP server on Cloudflare Workers, and learned why createMcpHandler gets a factory that builds a new McpServer for every request, so users never share state.
2. What was hard: My first deploy failed because my new Cloudflare account had no workers.dev subdomain. I set up kiranahmed-dev in the dashboard, deployed again, and then connected the server in both Claude and ChatGPT.
3. What I will learn next: I want to learn how to design better tools and add sign-in, so the server can safely serve real clients.


