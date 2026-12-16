import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { getNote, noteIdSchema, noteSchema } from "../notes/store";
import { storageError, toolError } from "./errors";

const inputSchema = z.object({
  id: noteIdSchema,
});

const outputSchema = z.object({
  note: noteSchema,
});

export function registerGetNote(server: McpServer): void {
  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Read exactly what the user wrote in one saved note: its full text, title and category, by its ID. Use this when the user asks what exactly they said or wrote about something they noted down. If you don't have the note's ID, find it first with list_notes.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }, ctx) => {
      const me = requireIdentity(ctx);
      let note;
      try {
        // Someone else's note isn't under this user's prefix, so it reads as missing.
        note = await getNote(me, id);
      } catch (error) {
        return storageError("get_note", error, "Try again in a moment.");
      }
      if (!note) {
        return toolError(`No note has the ID ${id}. Use list_notes to find valid note IDs.`);
      }

      return {
        content: [{ type: "text", text: `${note.title} [${note.category}]\n\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );
}
