import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes } from "./notes";

// Shared pieces of the schemas, so every tool describes a note the same way.
const noteId = z
  .uuid()
  .describe("The note's ID, as returned by list_notes or create_note. Never guess one.");
const noteSummary = z.object({
  id: z.string().describe("The note's ID, for get_note or delete_note."),
  title: z.string().describe("The note's title."),
  createdAt: z.string().describe("When the note was created, in ISO 8601 (UTC)."),
});
const fullNote = noteSummary.extend({ body: z.string().describe("The full text of the note.") });

// Every tool here works only inside Stockroom's own notes store, so none of
// them reaches the outside world.
const closedWorld = { openWorldHint: false } as const;

// What every tool returns when KV itself fails (an outage, a rate limit, a
// cursor KV rejects). The model gets a plain next step; the real error goes
// to the Worker's logs for us, not to the model, because it can carry
// internal detail the model can't act on.
function storeUnavailable(tool: string, error: unknown) {
  console.error(`${tool}: KV call failed`, error);
  return {
    content: [
      {
        type: "text" as const,
        text: "The notes store could not be reached just now. Nothing was changed. Try the same call again in a moment.",
      },
    ],
    isError: true,
  };
}

// Request scope: the handler calls this factory for EVERY request, so each
// request gets its own McpServer and nothing leaks from one caller to another.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "Lists the sales reps' account notes, a page at a time, with each note's ID, title and creation time. " +
        "Use it to see which notes exist or to find a note's ID. " +
        "It does not return the note text; use get_note with an ID for that.",
      inputSchema: z.object({
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(20)
          .describe("How many notes to return, from 1 to 50. Defaults to 20."),
        cursor: z
          .string()
          .max(1024)
          .optional()
          .describe("The nextCursor from a previous list_notes call, to get the next page. Omit for the first page."),
      }),
      outputSchema: z.object({
        notes: z.array(noteSummary),
        nextCursor: z
          .string()
          .nullable()
          .describe("Pass this as cursor to get the next page. null means this is the last page."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, ...closedWorld },
    },
    async ({ limit, cursor }) => {
      let result: Awaited<ReturnType<typeof listNotes>>;
      try {
        result = await listNotes(env.NOTES, limit, cursor);
      } catch (error) {
        return storeUnavailable("list_notes", error);
      }
      const lines = result.notes.map((n) => `- ${n.title} (id ${n.id}, created ${n.createdAt})`);
      const more = result.nextCursor ? "\nMore notes exist; call list_notes again with the nextCursor." : "";
      // An empty later page is not the same as an empty store, so say which.
      const empty = cursor
        ? "No more notes after this cursor. Call list_notes without a cursor to start from the first page."
        : "There are no notes yet.";
      const text = result.notes.length ? `${result.notes.length} note(s):\n${lines.join("\n")}${more}` : empty;
      return { content: [{ type: "text", text }], structuredContent: result };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Returns one account note in full: its title, text and creation time. " +
        "Use it when you have a note's ID and need what the note says. " +
        "If you don't have the ID, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: fullNote,
      annotations: { readOnlyHint: true, destructiveHint: false, ...closedWorld },
    },
    async ({ id }) => {
      let note: Awaited<ReturnType<typeof getNote>>;
      try {
        note = await getNote(env.NOTES, id);
      } catch (error) {
        return storeUnavailable("get_note", error);
      }
      if (!note) {
        return {
          content: [{ type: "text", text: `No note has the ID ${id}. Call list_notes to see the IDs that exist.` }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: `Note "${note.title}" (created ${note.createdAt}):\n${note.body}` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a new account note",
      description:
        "Saves a new account note, such as what a customer asked for on a call, and returns it with its new ID. " +
        "Use it when the user wants to record something. " +
        "It always creates a new note; it does not change an existing one.",
      inputSchema: z.object({
        title: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe('A short title, up to 120 characters, for example "Karachi Foods: price list by Friday".'),
        body: z
          .string()
          .trim()
          .min(1)
          .max(2000)
          .describe("The note itself, up to 2,000 characters."),
      }),
      outputSchema: fullNote,
      // Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, ...closedWorld },
    },
    async ({ title, body }) => {
      let note: Awaited<ReturnType<typeof createNote>>;
      try {
        note = await createNote(env.NOTES, title, body);
      } catch (error) {
        return storeUnavailable("create_note", error);
      }
      return {
        content: [{ type: "text", text: `Saved note "${note.title}" with ID ${note.id}.` }],
        structuredContent: note,
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently deletes one account note by its ID. It cannot be undone. " +
        "Use it only when the user asks to remove a specific note. " +
        "If you don't have the ID, call list_notes first.",
      inputSchema: z.object({ id: noteId }),
      outputSchema: z.object({
        id: z.string().describe("The ID of the note that was deleted."),
        deleted: z.literal(true),
      }),
      // Destructive: the host should ask before running it. Idempotent:
      // deleting the same note twice leaves the store the same as once.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, ...closedWorld },
    },
    async ({ id }) => {
      let deleted: boolean;
      try {
        deleted = await deleteNote(env.NOTES, id);
      } catch (error) {
        return storeUnavailable("delete_note", error);
      }
      if (!deleted) {
        return {
          content: [{ type: "text", text: `No note has the ID ${id}, so nothing was deleted. Call list_notes to see the IDs that exist.` }],
          isError: true,
        };
      }
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    },
  );

  return server;
}

// Module scope: created once when the Worker starts and shared by all
// requests. That is safe because it holds only configuration, no request data.
// The notes themselves live in KV (env.NOTES), never in this module's memory,
// because each request may be answered by a different copy of the Worker.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
