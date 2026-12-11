// ⚠️ A DELIBERATELY BAD TOOL, kept only for comparison with
// src/tools/create-note.ts (see TOOL-DESIGN-COMPARISON.md).
//
// It is NOT registered: src/server.ts never imports this file, so Wrangler
// never bundles it and no client can call it. TypeScript still checks it.
//
// Everything below is a mistake on purpose. Don't copy it.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createNote } from "../notes/store";

// Loose schema: one vague string, no limits, no descriptions, and a "type"
// field that could be anything (and is then silently ignored).
const inputSchema = z.object({
  data: z.string(),
  type: z.string().optional(),
});

export function registerBadCreateNote(server: McpServer): void {
  server.registerTool(
    // Vague name: "save" what? It matches almost any request with "save" in it,
    // and nothing in a request like "jot this down" or "remember this".
    "save",
    {
      // No title, no description, no outputSchema, no annotations: the model
      // has only the name to go on, and the host must assume the worst.
      inputSchema,
    },
    async ({ data }) => {
      // No error handling: a KV failure throws, and the model gets an opaque
      // error with no idea whether the note was saved.
      await createNote({ title: data.slice(0, 100), body: data, category: "general" });
      // No ID and no structured content: the model can't read, cite or delete
      // what it just saved.
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
