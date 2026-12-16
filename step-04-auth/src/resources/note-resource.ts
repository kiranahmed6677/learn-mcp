import { type McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import type { ServerContext } from "@modelcontextprotocol/server";
import { requireIdentity } from "../auth/identity";
import { getNote, listNotes, type Note, noteIdSchema, type NoteOwner, type NoteSummary } from "../notes/store";

// One URI per note. The tools find notes by ID; a resource gives the same note
// a fixed address the host app (or the user) can pick and attach to a chat.
export const noteUri = (id: string): string => `note://${id}`;

// resources/list has no paging for template results in this SDK, so the list
// is capped to keep the reply small. list_notes (with its cursor) still reaches
// every note, and resources/read works for any note ID, listed or not.
const MAX_LISTED = 100;
const KV_PAGE = 50;

async function listForResources(owner: NoteOwner): Promise<NoteSummary[]> {
  const notes: NoteSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await listNotes(owner, { limit: KV_PAGE, cursor });
    notes.push(...page.notes);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && notes.length < MAX_LISTED);
  return notes.slice(0, MAX_LISTED);
}

/** The note as Markdown: what the host puts into the model's context. */
function toMarkdown(note: Note): string {
  return [
    `# ${note.title}`,
    "",
    `- Category: ${note.category}`,
    `- Created: ${note.createdAt}`,
    `- ID: ${note.id}`,
    "",
    note.body,
  ].join("\n");
}

export function registerNoteResource(server: McpServer): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      // Fills resources/list, so hosts can show the notes in a picker.
      // Only the caller's own notes appear in the picker.
      list: async (ctx: ServerContext) => ({
        resources: (await listForResources(requireIdentity(ctx))).map((note) => ({
          uri: noteUri(note.id),
          name: note.title,
          title: note.title,
          description: `A ${note.category} note, created ${note.createdAt}.`,
          mimeType: "text/markdown",
          annotations: { lastModified: note.createdAt },
        })),
      }),
    }),
    {
      title: "Stockroom note",
      description:
        "One of the user's saved Stockroom notes (title, category, date and full text), to attach as context. Note IDs come from list_notes or create_note.",
      mimeType: "text/markdown",
      // Notes change whenever one is created or deleted, and from step 4 they
      // belong to one user, so no cache may keep or share them.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    async (uri, { id }, ctx) => {
      const me = requireIdentity(ctx);
      // The URI comes from the client, so check it before touching KV
      // (spec: servers MUST validate resource URIs).
      const parsed = noteIdSchema.safeParse(id);
      if (!parsed.success) {
        throw new ResourceNotFoundError(uri.href, `${uri.href} is not a note URI. Use note://<id> with an ID from list_notes.`);
      }
      const note = await getNote(me, parsed.data);
      // A missing note is an error (-32602 with the URI), never empty contents.
      if (note === null) {
        throw new ResourceNotFoundError(uri.href, `No note has the ID ${parsed.data}. Use list_notes to find valid IDs.`);
      }
      return {
        contents: [{ uri: noteUri(note.id), mimeType: "text/markdown", text: toMarkdown(note) }],
      };
    },
  );
}
