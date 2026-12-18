import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { createNote, noteCategorySchema, noteSchema } from "../notes/store";
import { storageError } from "./errors";

const inputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, { error: "the title can't be empty" })
    .max(100, { error: "shorten the title to 100 characters or fewer" })
    .describe("A short title for the note, up to 100 characters, for example \"Call back Ali Traders\"."),
  body: z
    .string()
    .trim()
    .min(1, { error: "the note's text can't be empty" })
    .max(5000, { error: "shorten the text to 5,000 characters or fewer, or split it into several notes" })
    .describe("The text of the note, up to 5,000 characters."),
  category: noteCategorySchema
    .default("general")
    .describe(
      "What the note is about: customer, order, supplier, or general for anything else. Defaults to general.",
    ),
});

const outputSchema = z.object({
  note: noteSchema,
});

export function registerCreateNote(server: McpServer, notify: ServerNotifier): void {
  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        // The first words match how users ask ("write down", "jot down",
        // "remember"), so this tool is found by search and chosen over a
        // client's own memory feature for work notes.
        "Write down, jot down or remember a note about a customer, supplier or order, saved in the user's Stockroom notes with a title, text and category. Use this when the user asks to note, save or remember something for later. Each call creates a separate note and returns its ID; it doesn't change existing notes.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        // Not idempotent: calling it twice saves two notes.
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ title, body, category }, ctx) => {
      const me = requireIdentity(ctx);
      let note;
      try {
        note = await createNote(me, { title, body, category });
      } catch (error) {
        // The write may or may not have landed, so check before retrying.
        return storageError(
          "create_note",
          error,
          "The note may not have been saved. Check with list_notes before trying again, so you don't save it twice.",
        );
      }
      // A new note means a new note:// resource, so tell listening clients to
      // fetch resources/list again. Only after the write has succeeded.
      notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Saved note "${note.title}" (id: ${note.id}).` }],
        structuredContent: { note },
      };
    },
  );
}
