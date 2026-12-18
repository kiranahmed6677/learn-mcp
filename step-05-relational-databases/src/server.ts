import { McpServer, type ServerNotifier } from "@modelcontextprotocol/server";
import { registerSummarizeNotes } from "./prompts/summarize-notes";
import { registerNoteResource } from "./resources/note-resource";
import { registerCreateNote } from "./tools/create-note";
import { registerDeleteNote } from "./tools/delete-note";
import { registerGetNote } from "./tools/get-note";
import { registerListCompanyMembers } from "./tools/list-company-members";
import { registerListNotes } from "./tools/list-notes";

/**
 * The per-request factory. createMcpHandler calls this once for every request,
 * so each request gets its own McpServer and nothing is shared between users.
 * The notes themselves live in Workers KV (src/notes/store.ts), not here.
 *
 * `notify` is the handler's notifier, passed in so the tools that change notes
 * can tell listening clients that the list of note resources changed.
 */
export function createServer(notify: ServerNotifier): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "1.0.0",
  });

  // Tools: the model decides when to call them.
  registerListNotes(server);
  registerGetNote(server);
  registerCreateNote(server, notify);
  registerDeleteNote(server, notify);
  // Admin-only: checks the caller's current role on every call.
  registerListCompanyMembers(server);

  // Resource: the host app or the user decides which notes to attach.
  registerNoteResource(server);

  // Prompt: the user picks it, usually from a slash menu.
  registerSummarizeNotes(server);

  return server;
}
