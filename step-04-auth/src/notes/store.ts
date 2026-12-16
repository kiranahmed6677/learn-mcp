import { env } from "cloudflare:workers";
import { z } from "zod";

// Why KV and not a Map in memory: Cloudflare runs many copies (isolates) of
// this Worker in many locations and may start or stop any of them at any time.
// A note kept in one copy's memory is invisible to the copy that answers the
// next call, and is lost when that copy is recycled. KV is shared by every copy.

// The kinds of note a Stockroom sales rep keeps. An enum stops the model from
// inventing a new category on every call.
export const NOTE_CATEGORIES = ["customer", "order", "supplier", "general"] as const;
// Custom messages tell the model how to fix a bad call, not just that it failed.
export const noteCategorySchema = z.enum(NOTE_CATEGORIES, {
  error: "use one of customer, order, supplier or general",
});

export const noteIdSchema = z
  .uuid({ error: "must be a note ID (a UUID) taken from list_notes or create_note" })
  .describe("The note's ID, a UUID returned by create_note or list_notes.");

export const noteSchema = z.object({
  id: noteIdSchema,
  title: z.string().describe("A short title for the note."),
  body: z.string().describe("The full text of the note."),
  category: noteCategorySchema.describe("What the note is about."),
  createdAt: z.iso.datetime().describe("When the note was created, in ISO 8601 (UTC)."),
});
export type Note = z.infer<typeof noteSchema>;

// What list_notes returns for each note: everything except the body, so a long
// list stays small in the model's context.
export const noteSummarySchema = noteSchema.omit({ body: true });
export type NoteSummary = z.infer<typeof noteSummarySchema>;

/** Whose notes: always the verified caller (requireIdentity), never tool input. */
export interface NoteOwner {
  orgId: string;
  userId: string;
}

// Every key starts with the company and the user, so one user's notes live under
// their own prefix: org:<orgId>:user:<userId>:note:<noteId>. Listing that prefix
// can't reach anyone else's keys.
function prefixFor(owner: NoteOwner): string {
  // A ":" inside an ID could make one owner's prefix look like another's.
  // Better Auth's IDs never contain one; this makes sure of it.
  for (const part of [owner.orgId, owner.userId]) {
    if (part === "" || part.includes(":")) throw new Error("Invalid note owner");
  }
  return `org:${owner.orgId}:user:${owner.userId}:note:`;
}
const keyFor = (owner: NoteOwner, id: string): string => `${prefixFor(owner)}${id}`;

export async function createNote(owner: NoteOwner, input: {
  title: string;
  body: string;
  category: Note["category"];
}): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    ...input,
    createdAt: new Date().toISOString(),
  };
  const { body: _body, ...summary } = note;
  // The summary also goes in the key's metadata, so listing needs one KV call
  // instead of one read per note.
  await env.NOTES.put(keyFor(owner, note.id), JSON.stringify(note), { metadata: summary });
  return note;
}

/** Returns null for a missing note and for someone else's note alike. */
export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
  const stored = await env.NOTES.get(keyFor(owner, id), "json");
  if (stored === null) return null;
  // Never trust stored data blindly: check it has the shape we expect.
  const parsed = noteSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

export async function listNotes(owner: NoteOwner, options: {
  limit: number;
  cursor?: string;
}): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await env.NOTES.list<NoteSummary>({
    prefix: prefixFor(owner),
    limit: options.limit,
    cursor: options.cursor,
  });
  const notes = page.keys.flatMap((key) => {
    const parsed = noteSummarySchema.safeParse(key.metadata);
    return parsed.success ? [parsed.data] : [];
  });
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

/** Deletes a note. Returns false if there was no such note. */
export async function deleteNote(owner: NoteOwner, id: string): Promise<boolean> {
  const key = keyFor(owner, id);
  const existing = await env.NOTES.get(key);
  if (existing === null) return false;
  await env.NOTES.delete(key);
  return true;
}
