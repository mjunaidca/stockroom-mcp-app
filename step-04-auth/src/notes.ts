// The notes store: every read and write of Workers KV goes through this file,
// so the tools in index.ts never build a key by hand.
//
// Layout (option B in Step 02's DISCUSSION.md, made per user in Step 04):
//   key      org:<orgId>:user:<userId>:note:<id>
//                                      one key per note, so two writes never collide;
//                                      the company and owner come first, so one
//                                      prefix lists exactly one person's notes
//   value    {id, title, body, tags, createdAt} as JSON, read by get_note
//   metadata {title, tags, createdAt}   returned by list() for free, so list_notes
//                                       needs one KV call instead of one per note
//
// KV metadata is limited to 1,024 bytes, so tags are short and few (the
// schemas in index.ts allow at most 5 of up to 30 characters each).

// Whose notes: the company and user from the verified token (see
// src/auth/caller.ts). Never from tool input, so no one can name someone
// else's prefix.
export interface Owner {
  orgId: string;
  userId: string;
}

// Every key for this owner's notes starts with this. Better Auth IDs are
// letters and digits only, so they can't contain ":" and break out of it.
const prefixFor = ({ orgId, userId }: Owner) => `org:${orgId}:user:${userId}:note:`;

export interface Note {
  id: string;
  title: string;
  body: string;
  tags: string[]; // lowercase, such as "karachi-foods"; may be empty
  createdAt: string; // ISO 8601, UTC
}

export type NoteSummary = Pick<Note, "id" | "title" | "tags" | "createdAt">;
// tags is optional here because notes saved before tags existed have none.
type NoteMetadata = Pick<Note, "title" | "createdAt"> & { tags?: string[] };

const keyFor = (owner: Owner, id: string) => `${prefixFor(owner)}${id}`;

export async function createNote(kv: KVNamespace, owner: Owner, title: string, body: string, tags: string[] = []): Promise<Note> {
  // The server makes the ID, so the model can never invent or reuse one.
  const note: Note = { id: crypto.randomUUID(), title, body, tags, createdAt: new Date().toISOString() };
  const metadata: NoteMetadata = { title: note.title, tags: note.tags, createdAt: note.createdAt };
  await kv.put(keyFor(owner, note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, owner: Owner, id: string): Promise<Note | null> {
  const note = await kv.get<Note>(keyFor(owner, id), "json");
  // Older notes were saved without tags; give every caller the same shape.
  return note ? { ...note, tags: note.tags ?? [] } : null;
}

export async function listNotes(
  kv: KVNamespace,
  owner: Owner,
  limit: number,
  cursor?: string,
  tag?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const prefix = prefixFor(owner);
  // Listing by this prefix is what keeps notes apart: KV only returns keys
  // that start with it, so another user's notes are never even read.
  const page = await kv.list<NoteMetadata>({ prefix, limit, cursor });
  const all = page.keys.map((key) => ({
    id: key.name.slice(prefix.length),
    // Metadata is always written by createNote; the fallbacks only guard
    // against a key someone added by hand in the dashboard, or a note saved
    // before tags existed.
    title: key.metadata?.title ?? "(untitled)",
    tags: key.metadata?.tags ?? [],
    createdAt: key.metadata?.createdAt ?? "",
  }));
  // KV can only filter by key prefix, not by metadata, so the tag filter runs
  // here, on one page. A page can therefore hold fewer than `limit` matches
  // (even none) while more pages still exist; nextCursor says so.
  const notes = tag ? all.filter((n) => n.tags.includes(tag)) : all;
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(kv: KVNamespace, owner: Owner, id: string): Promise<boolean> {
  const key = keyFor(owner, id);
  // KV's delete succeeds even for a missing key, so check first. The check
  // and the delete are two calls, which is fine for notes (see DISCUSSION.md).
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
