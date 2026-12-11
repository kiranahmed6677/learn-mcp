# Step 03 notes: resources and prompts

**Live MCP URL:** https://learn-mcp-step-03.kiranahmed-dev.workers.dev/mcp

The step 2 notes server now offers each note three ways:

- **Tools** (the model picks them): `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Resource** (the host app or the user picks it): every note at `note://{id}`, through one resource template. `resources/list` shows up to 100 notes, and `resources/read` returns a note as Markdown (title, category, date, ID, then the text). Reads are marked `ttlMs: 0` and `cacheScope: "private"`, because notes change and, from step 4, belong to one user. A missing note or a URI that isn't a note ID returns error `-32602` with the URI, never empty contents.
- **Prompt** (the user picks it): `summarize_notes`, with an optional `tag` that is a note category (`customer`, `order`, `supplier` or `general`).

KV keeps every note; nothing is held in the Worker's memory between requests.

## The list-changed notification

`create_note` and `delete_note` call `notify.resourcesChanged()` after a successful write. `notify` is the handler's notifier from `createMcpHandler`, passed into `createServer` in `src/index.ts`.

**Why it only reaches clients with an open `subscriptions/listen` stream on the same handler.** The 2026-07-28 spec has no protocol sessions, so the server keeps no list of connected clients. The only way to receive a notification is to hold a `subscriptions/listen` request open and say which notifications you want (`resourcesListChanged: true`). The handler's `notify` publishes to an in-memory bus inside that one handler, in one Worker isolate. So the notification reaches only streams held open by that same handler in the same isolate. In production Cloudflare runs many isolates in many places, so a `create_note` answered in one isolate never reaches a stream held by another one.

**Why that is fine for this step.**
- The notification is only a hint to refresh. Note reads are cached for 0 ms, so a client that misses one still sees fresh notes the next time it calls `resources/list` or `resources/read`.
- Under `wrangler dev` there is one isolate, so you can watch it work locally.
- Delivering events reliably across isolates needs shared state. That comes later in the bootcamp: Durable Objects in step 11 and Events in step 15.

One more limit: the Vitest harness refuses to let one request write into another request's stream ("Cannot perform I/O on behalf of a different request"). So the tests check only that a listen stream is acknowledged, and the notification itself is checked by hand with the curl commands below.

### Watch it arrive with curl

Run `npm run dev` in this folder. The commands below are for Git Bash, which comes with Git for Windows; in PowerShell the JSON quoting gets in the way.

Terminal 1 holds a `subscriptions/listen` stream open:

```bash
curl -N http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'mcp-method: subscriptions/listen' \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"}}}}'
```

It prints `notifications/subscriptions/acknowledged` and then waits.

Terminal 2 creates a note while that stream is open:

```bash
curl http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -H 'mcp-protocol-version: 2026-07-28' \
  -H 'mcp-method: tools/call' \
  -H 'mcp-name: create_note' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Curl test","body":"Watch the stream."},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1.0.0"}}}}'
```

Terminal 1 then shows `notifications/resources/list_changed`. Its `_meta` has the `subscriptionId` of your listen request. Stop the stream with Ctrl+C.

## Why MCP prompts are rarely used today, and how a skill differs

**Why prompts are rare.**
- A prompt only does anything if a person goes looking for it. The user has to open a menu and pick it, and many clients show prompts poorly or not at all.
- ChatGPT doesn't surface them as slash commands the way Claude does.
- The model can't reach for a prompt when it would help, because prompts are user-controlled.
- A prompt is only a message template, so the know-how has to fit in one message the user sends.

**How a skill served over MCP (step 10) differs.**
- **Who picks it.** The model does. The server lists each skill's name and a one-line description, and the model decides the skill is relevant to the task, just as it chooses a tool. The user doesn't need to know it exists.
- **When it loads.** Only when needed. At first only the short description sits in context. The model reads the full instructions, and any files it points to, with `resources/read` (`skill://...`) only when a task calls for them. A prompt's whole text lands in the chat the moment the user picks it.
- **Why it works better across clients.** Skills are built on resources and tools, which every client in this bootcamp already supports. They don't depend on a client having a prompt menu. The same procedure works whether the user asks in Claude, Claude Desktop or ChatGPT, and the server can update the skill for everyone at once.

`summarize_notes` is a fair use of a prompt: it is short and user-triggered, and it only tells the model to use the notes tools and resources. In step 10, procedures like it become skills.

## Tool, resource or prompt? A review of the whole server

The question for each feature is who should decide when it is used: the model (tool), the host app or user (resource), or the user (prompt).

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model needs to find notes on its own in the middle of a task, with inputs it chooses (`limit`, `cursor`). It's read-only, and its annotations say so. |
| `get_note` | Tool | The model reads a note's full text when a question needs it, using an ID it just found. Even though the same note is also a resource, this must stay a tool: only tools let the model fetch data on its own, and every client supports tools. |
| `create_note` | Tool | It changes data. Anything with a side effect is a tool, never a resource or prompt. It isn't idempotent, and its annotations say so. |
| `delete_note` | Tool | It changes data and can't be undone, so it is a tool marked `destructiveHint: true` and the host should ask before running it. |
| `note://{id}` | Resource (template) | A note is read-only data with a stable address. The user or the app chooses which notes to attach as context, for example "use this note" from a picker, instead of hoping the model calls `get_note`. A template covers every note with one registration. |
| `summarize_notes` | Prompt | A task the user starts on purpose ("summarize my supplier notes"), with an argument they fill in. It does nothing itself; it only tells the model how to use the tools and resources. |
| List-changed notification | None of the three | It's a notification, not a primitive. It tells listening clients that the resource list changed, so they can fetch `resources/list` again. |

The same notes are reachable three ways on purpose: the model uses the tools, the user attaches resources, and the prompt starts a task that uses both.

### Suggestions (not moved)

1. **Make `summarize_notes` a skill in step 10.** It's a reusable procedure, and a skill lets the model load it whenever a user asks for a summary in their own words, in any client, instead of only when someone picks it from a prompt menu.
2. **Give `list_notes` an optional `category` filter.** Today the prompt has to tell the model to filter by category itself, which costs extra steps and context. A filter on the tool fixes that at the source. This changes a tool's input rather than moving anything between primitives.
3. **Have `get_note` and `create_note` return a `resource_link` to `note://{id}`** next to their text. A client that supports resources can then show the note as something the user can open or attach. The tools stay tools; they just point to the resource.

Nothing should move from tool to resource: every tool either changes data or has to be callable by the model.

## Test results

Tested against the live server above.

| Client | What I tested | Result | Evidence |
| --- | --- | --- | --- |
| claude.ai | `summarize_notes` prompt | It appeared in the **+** menu as "Summarize my notes". Run with `tag` = `supplier`, it used learn-mcp-step-03 to summarize only the supplier note. | [claude.png](claude.png) |
| claude.ai | Attaching a note resource | Claude's menu did not offer the note resources to attach, so I checked them in the MCP Inspector instead. | — |
| MCP Inspector | Resources | It listed 3 notes and the `note://{id}` template, and reading one note returned its Markdown. | [inspector-resource.png](inspector-resource.png) |
| ChatGPT | Resources and prompts | Neither is shown in a menu. Asking "Summarize my supplier notes" with @learn-mcp-step-03 worked through the notes tools. | [chatgpt.png](chatgpt.png) |

What this shows: the prompt works in Claude, and the resources work on the server (seen in the Inspector), but neither client lets me attach note resources from a menu today. ChatGPT reaches the same notes only through the tools, which is why the tools stay tools.

## Reflection

1. What I learned: An MCP server offers three things: tools the model picks, resources the user or app attaches, and prompts the user picks from a menu. I exposed each note as a note://{id} resource and added a summarize_notes prompt.
2. What was hard: Claude showed my prompt but not my resources to attach, and ChatGPT showed neither. I used the MCP Inspector to prove the resources work, and learned that client support for resources and prompts differs.
3. What I will learn next: How sign-in and per-user data work in Step 04, so each user only sees their own notes.
