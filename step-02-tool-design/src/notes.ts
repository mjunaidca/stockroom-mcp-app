// The notes store: every read and write of Workers KV goes through this file,
// so the tools in index.ts never build a key by hand.
//
// Layout (option B in DISCUSSION.md):
//   key      note:<id>                 one key per note, so two writes never collide
//   value    {id, title, body, createdAt} as JSON, read by get_note
//   metadata {title, createdAt}         returned by list() for free, so list_notes
//                                       needs one KV call instead of one per note

// Every note key starts with this. Step 04 puts the user in front of it and
// step 07 the company, so this is the one line that changes.
const PREFIX = "note:";

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: string; // ISO 8601, UTC
}

export type NoteSummary = Pick<Note, "id" | "title" | "createdAt">;
type NoteMetadata = Pick<Note, "title" | "createdAt">;

const keyFor = (id: string) => `${PREFIX}${id}`;

export async function createNote(kv: KVNamespace, title: string, body: string): Promise<Note> {
  // The server makes the ID, so the model can never invent or reuse one.
  const note: Note = { id: crypto.randomUUID(), title, body, createdAt: new Date().toISOString() };
  const metadata: NoteMetadata = { title: note.title, createdAt: note.createdAt };
  await kv.put(keyFor(note.id), JSON.stringify(note), { metadata });
  return note;
}

export async function getNote(kv: KVNamespace, id: string): Promise<Note | null> {
  return kv.get<Note>(keyFor(id), "json");
}

export async function listNotes(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const page = await kv.list<NoteMetadata>({ prefix: PREFIX, limit, cursor });
  const notes = page.keys.map((key) => ({
    id: key.name.slice(PREFIX.length),
    // Metadata is always written by createNote; the fallbacks only guard
    // against a key someone added by hand in the dashboard.
    title: key.metadata?.title ?? "(untitled)",
    createdAt: key.metadata?.createdAt ?? "",
  }));
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

// Returns false when there was no such note, so the tool can say so.
export async function deleteNote(kv: KVNamespace, id: string): Promise<boolean> {
  const key = keyFor(id);
  // KV's delete succeeds even for a missing key, so check first. The check
  // and the delete are two calls, which is fine for notes (see DISCUSSION.md).
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
