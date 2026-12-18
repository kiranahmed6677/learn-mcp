import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { listNotes, noteSummarySchema } from "../notes/store";
import { storageError, toolError } from "./errors";

const inputSchema = z.object({
  limit: z
    .number()
    .int({ error: "use a whole number from 1 to 50" })
    .min(1, { error: "use a limit of at least 1" })
    .max(50, { error: "use a limit of 50 or less, and fetch more with cursor" })
    .default(20)
    .describe("How many notes to return, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe("The nextCursor from a previous list_notes result, to get the next page. Leave it out for the first page."),
});

const outputSchema = z.object({
  notes: z.array(noteSummarySchema).describe("The notes on this page, without their bodies."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to get the next page, or null if there are no more notes."),
});

export function registerListNotes(server: McpServer): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "Show or look up what the user has written down in their saved notes: each note's ID, title, category and creation time, but not its text. Use this when the user asks what they wrote down, noted or saved, or to find a note's ID before reading or deleting it. Returns up to `limit` notes per page, in no particular order. To read a note's full text, use get_note.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, cursor }, ctx) => {
      // Whose notes: the verified caller, never a tool argument.
      const me = requireIdentity(ctx);
      let output;
      try {
        output = await listNotes(me, { limit, cursor });
      } catch (error) {
        // KV rejects a cursor it didn't issue (or one that has expired). That is
        // the model's input, so say how to recover rather than blame storage.
        if (cursor !== undefined) {
          console.error("list_notes: KV list failed with a cursor", error);
          return toolError(
            "That cursor is invalid or has expired. Call list_notes again without cursor to start from the first page.",
          );
        }
        return storageError("list_notes", error, "Try again in a moment.");
      }

      const lines = output.notes.map((n) => `- ${n.title} [${n.category}] (id: ${n.id})`);
      let text = output.notes.length === 0 ? "There are no notes yet." : `${output.notes.length} note(s):\n${lines.join("\n")}`;
      if (output.nextCursor) {
        text += "\nMore notes are available: call list_notes again with the nextCursor.";
      }

      return {
        content: [{ type: "text", text }],
        structuredContent: output,
      };
    },
  );
}
