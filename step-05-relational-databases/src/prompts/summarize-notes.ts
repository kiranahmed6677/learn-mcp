import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { noteCategorySchema } from "../notes/store";

// Prompt arguments always travel as strings. `tag` is a note's category, so the
// same enum as the tools checks it, and a wrong value gets a clear error.
const argsSchema = z.object({
  tag: noteCategorySchema
    .optional()
    .describe("Only summarize notes in this category: customer, order, supplier or general. Leave empty for all notes."),
});

export function registerSummarizeNotes(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description:
        "Summarize the user's saved Stockroom notes, optionally only one category, grouped by topic with follow-ups called out.",
      argsSchema,
    },
    // A prompt only builds messages: it reads no data and changes nothing. The
    // model then fetches the notes itself with the tools and resources, so the
    // summary always uses the notes as they are when it runs.
    ({ tag }) => {
      const scope = tag ? `my ${tag} notes (category "${tag}")` : "all of my notes";
      const filterStep = tag
        ? `Keep only the notes whose category is "${tag}". list_notes has no filter, so check each note's category yourself.`
        : "Include every note.";
      return {
        description: `Summarize ${scope}.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: [
                `Summarize ${scope} in my Stockroom notes.`,
                "",
                "1. Call list_notes with limit 50. If it returns nextCursor, call it again with that cursor until there are no more pages.",
                `2. ${filterStep}`,
                "3. For each note you keep, read its full text with get_note, or from its note://{id} resource if it is already attached to this chat.",
                "4. Write the summary grouped by customer, order, supplier and general, using only the groups that have notes. Give each note one line with its title, and list any follow-ups (calls, quotes, deadlines) at the end.",
                "",
                "Use only what the notes say. If there are no matching notes, say so plainly instead of inventing a summary.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );
}
