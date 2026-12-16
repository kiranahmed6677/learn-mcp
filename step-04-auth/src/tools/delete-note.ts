import type { McpServer, ServerNotifier } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireIdentity } from "../auth/identity";
import { deleteNote, noteIdSchema } from "../notes/store";
import { storageError, toolError } from "./errors";

const inputSchema = z.object({
  id: noteIdSchema,
});

const outputSchema = z.object({
  deletedId: z.uuid().describe("The ID of the note that was deleted."),
});

export function registerDeleteNote(server: McpServer, notify: ServerNotifier): void {
  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one saved note by its ID. Use this only when the user asks to delete or remove a specific note. A deleted note can't be recovered. If you don't have the note's ID, find it first with list_notes.",
      inputSchema,
      outputSchema,
      annotations: {
        readOnlyHint: false,
        // Destructive: the note is gone for good, so hosts should ask first.
        destructiveHint: true,
        // Idempotent: deleting the same note again changes nothing more.
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ id }, ctx) => {
      const me = requireIdentity(ctx);
      let deleted;
      try {
        // Only this user's own note can be deleted: the key includes their prefix.
        deleted = await deleteNote(me, id);
      } catch (error) {
        // delete_note is idempotent, so a retry is safe.
        return storageError("delete_note", error, "Nothing may have been deleted. It's safe to try again.");
      }
      if (!deleted) {
        return toolError(
          `No note has the ID ${id}, so nothing was deleted. Use list_notes to find valid note IDs.`,
        );
      }

      // The note's resource is gone, so the resource list changed. Nothing is
      // sent when there was no such note, because nothing changed.
      notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { deletedId: id },
      };
    },
  );
}
