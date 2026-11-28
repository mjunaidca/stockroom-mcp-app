import { McpServer, ResourceNotFoundError, ResourceTemplate, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { createNote, deleteNote, getNote, listNotes } from "./notes";
import { listCompanyMembers, MEMBER_LIST_LIMIT } from "./company";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth } from "./auth/auth";
import { callerFrom, resolveCaller, toAuthInfo, type AccessTokenClaims, type Caller } from "./auth/caller";

// Shared pieces of the schemas, so every tool describes a note the same way.
const noteId = z
  .uuid()
  .describe("The note's ID, as returned by list_notes or create_note. Never guess one.");
// One tag: lowercase letters, digits and dashes, such as "karachi-foods" or
// "follow-up". Upper case and spaces around it are cleaned up first, so
// "Karachi-Foods " and "karachi-foods" are the same tag.
const tag = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9][a-z0-9-]{0,29}$/, "A tag is 1 to 30 lowercase letters, digits or dashes, such as karachi-foods.");
const noteSummary = z.object({
  id: z.string().describe("The note's ID, for get_note or delete_note."),
  title: z.string().describe("The note's title."),
  tags: z.array(z.string()).describe("The note's tags, such as the customer or the kind of note. May be empty."),
  createdAt: z.string().describe("When the note was created, in ISO 8601 (UTC)."),
});
const fullNote = noteSummary.extend({ body: z.string().describe("The full text of the note.") });

// Every tool here works only inside Stockroom's own notes store, so none of
// them reaches the outside world.
const closedWorld = { openWorldHint: false } as const;

// resources/list shows at most this many notes. The SDK's list handler has no
// paging (it ignores the cursor), so the list must be capped; a rep with more
// notes than this finds the rest with list_notes, which does page.
const RESOURCE_LIST_LIMIT = 100;

// A note's resource URI. The ID is the UUID from createNote, so the URI is a
// stable address: the same note always has the same URI.
const noteUri = (id: string) => `note://${id}`;
const isUuid = (value: string) => z.uuid().safeParse(value).success;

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
//
// `caller` is who this request is for (user, company, role), resolved from
// the verified token before the server is built. Every tool below closes
// over it, so no tool ever takes a user or company ID as input.
function createServer({ authInfo }: McpRequestContext): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" });

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "Lists your own account notes (only the signed-in user's, in the company they connected), a page at a time, with each note's ID, title, tags and creation time. " +
        "Use it to see which notes exist, to find a note's ID, or to find the notes with one tag. " +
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
        tag: tag
          .optional()
          .describe('Only return notes with this tag, such as "karachi-foods". Omit to list every note.'),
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
    async ({ limit, cursor, tag }) => {
      let result: Awaited<ReturnType<typeof listNotes>>;
      try {
        result = await listNotes(env.NOTES, caller, limit, cursor, tag);
      } catch (error) {
        return storeUnavailable("list_notes", error);
      }
      const lines = result.notes.map(
        (n) => `- ${n.title} (id ${n.id}, created ${n.createdAt}${n.tags.length ? `, tags ${n.tags.join(", ")}` : ""})`,
      );
      const more = result.nextCursor ? "\nMore notes exist; call list_notes again with the nextCursor." : "";
      // An empty page is not the same as an empty store, so say which. With a
      // tag, a page can be empty while later pages still hold matches.
      const empty = result.nextCursor
        ? `No notes${tag ? ` tagged ${tag}` : ""} on this page, but more pages exist. Call list_notes again with the nextCursor.`
        : cursor
          ? "No more notes after this cursor. Call list_notes without a cursor to start from the first page."
          : tag
            ? `No notes are tagged ${tag}.`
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
        note = await getNote(env.NOTES, caller, id);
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
        content: [
          {
            type: "text",
            text: `Note "${note.title}" (created ${note.createdAt}${note.tags.length ? `, tags ${note.tags.join(", ")}` : ""}):\n${note.body}`,
          },
        ],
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
        tags: z
          .array(tag)
          .max(5)
          .default([])
          .describe('Up to 5 tags, such as the customer and the kind of note: ["karachi-foods", "follow-up"]. Optional.'),
      }),
      outputSchema: fullNote,
      // Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, ...closedWorld },
    },
    async ({ title, body, tags }) => {
      let note: Awaited<ReturnType<typeof createNote>>;
      try {
        // A Set drops a tag given twice.
        note = await createNote(env.NOTES, caller, title, body, [...new Set(tags)]);
      } catch (error) {
        return storeUnavailable("create_note", error);
      }
      // Tell listening clients the resource list changed (see the comment on
      // the handler at the bottom of this file for who actually hears it).
      handler.notify.resourcesChanged();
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
        deleted = await deleteNote(env.NOTES, caller, id);
      } catch (error) {
        return storeUnavailable("delete_note", error);
      }
      if (!deleted) {
        return {
          content: [{ type: "text", text: `No note has the ID ${id}, so nothing was deleted. Call list_notes to see the IDs that exist.` }],
          isError: true,
        };
      }
      handler.notify.resourcesChanged();
      return {
        content: [{ type: "text", text: `Deleted note ${id}.` }],
        structuredContent: { id, deleted: true as const },
      };
    },
  );

  // Admin only: shows the role check at work. The role comes from the
  // member table on this very request (src/auth/caller.ts), so a demoted
  // admin loses this tool on their next call.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's company (the one they connected with), with each person's name, email, role (admin or member) and when they joined. " +
        `Only company admins may use it; for anyone else it returns a permission error. Shows at most ${MEMBER_LIST_LIMIT} people.`,
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            name: z.string().describe("The person's name."),
            email: z.string().describe("The person's email address."),
            role: z.string().describe("Their role in the company: admin or member."),
            joinedAt: z.string().describe("When they joined the company, in ISO 8601 (UTC)."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, ...closedWorld },
    },
    async () => {
      if (caller.role !== "admin") {
        // The MCP version of HTTP 403: the caller is known, but not allowed.
        // A tool error (not a protocol error) so the model can explain it.
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can list members, and your role in this company is member. Ask an admin of your company.",
            },
          ],
          isError: true,
        };
      }
      let members: Awaited<ReturnType<typeof listCompanyMembers>>;
      try {
        members = await listCompanyMembers(caller.orgId);
      } catch (error) {
        console.error("list_company_members failed", error);
        return {
          content: [{ type: "text", text: "The company directory is unavailable right now. Try again in a moment." }],
          isError: true,
        };
      }
      const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return {
        content: [{ type: "text", text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }],
        structuredContent: { members },
      };
    },
  );

  // Resources: the same notes, but chosen by the person or the app instead of
  // the model. One template covers every note; its list callback is what
  // resources/list shows, and its read callback answers resources/read.
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", {
      list: async () => {
        const { notes } = await listNotes(env.NOTES, caller, RESOURCE_LIST_LIMIT);
        return {
          resources: notes.map((n) => ({
            uri: noteUri(n.id),
            name: n.title,
            title: n.title,
            description: `Account note created ${n.createdAt}${n.tags.length ? `, tagged ${n.tags.join(", ")}` : ""}.`,
            mimeType: "text/plain",
            // lastModified lets a host sort or show the date without reading.
            annotations: n.createdAt ? { lastModified: n.createdAt } : undefined,
          })),
        };
      },
    }),
    {
      title: "Account note",
      description: "One of your account notes, as plain text: its title, when it was created, and what it says.",
      mimeType: "text/plain",
    },
    async (uri, { id }) => {
      // A template variable can come back as a list; a note ID is one value.
      const noteId = Array.isArray(id) ? id[0] : id;
      // Anything that is not a UUID cannot be a note, so don't ask KV.
      // The spec says a missing resource is an error, never empty contents.
      if (!noteId || !isUuid(noteId)) throw new ResourceNotFoundError(uri.href);
      const note = await getNote(env.NOTES, caller, noteId);
      if (!note) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. List resources or call list_notes to see the notes that exist.`);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "text/plain",
            text: `${note.title}\nCreated ${note.createdAt}${note.tags.length ? `\nTags: ${note.tags.join(", ")}` : ""}\n\n${note.body}`,
          },
        ],
      };
    },
  );

  // A prompt: a ready-made request the PERSON picks (often from a slash menu),
  // not something the model calls. prompts/get only builds the messages; it
  // reads nothing and changes nothing. The model then does the work with the
  // tools above, so the summary is always built from the live notes.
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize account notes",
      description:
        "Summarizes your account notes from the last 7 days, grouped by customer, with follow-ups and anything urgent. " +
        "Optionally only the notes with one tag.",
      // Prompt arguments are always strings on the wire, and this one is optional.
      argsSchema: z.object({
        tag: tag
          .optional()
          .describe('Only summarize notes with this tag, such as "karachi-foods". Leave empty for all notes.'),
      }),
    },
    ({ tag }) => {
      // The model has no clock, so give it the dates the summary covers.
      const today = new Date();
      const weekAgo = new Date(today.getTime() - 7 * 24 * 60 * 60 * 1000);
      const day = (d: Date) => d.toISOString().slice(0, 10);
      const which = tag ? `the account notes tagged "${tag}"` : "all the account notes";
      return {
        description: tag ? `Summary of notes tagged ${tag}` : "Summary of this week's notes",
        messages: [
          {
            role: "user" as const,
            content: {
              type: "text" as const,
              text: [
                `Summarize ${which} created from ${day(weekAgo)} to ${day(today)} (today).`,
                "",
                "How to get them:",
                `1. Call list_notes${tag ? ` with tag "${tag}"` : ""} and keep calling it with nextCursor until nextCursor is null.`,
                "2. Keep only the notes created in that date range.",
                "3. For each one, call get_note with its ID to read the full text. (Notes I attached as note:// resources are already in this conversation; don't fetch those again.)",
                "",
                "Then write the summary:",
                "- Group the notes by customer.",
                "- Under each customer, give the key points in one or two lines, and list each follow-up with its date if the note gives one.",
                "- Start with anything urgent or overdue.",
                "- End with how many notes you summarized, and how many older notes you left out.",
                "",
                "Use only what the notes say. If there are no notes in the range, say so plainly instead of guessing.",
              ].join("\n"),
            },
          },
        ],
      };
    },
  );

  return server;
}

// Module scope: created once when the Worker starts and shared by all
// requests. That is safe because it holds only configuration, no request data.
// The notes themselves live in KV (env.NOTES), never in this module's memory,
// because each request may be answered by a different copy of the Worker.
//
// handler.notify publishes list-changed notices to clients that hold a
// subscriptions/listen request open. It is an in-memory bus, so it only
// reaches listeners connected to THIS copy of the Worker. A note created on
// another copy never reaches them. That is acceptable here: the notice is
// only a hint to re-list, and a client that misses it simply sees the new
// note the next time it lists. Reaching every listener needs shared state,
// which Durable Objects give us in step 11.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// /mcp only answers requests that carry a valid access token from our own
// auth server: signature (our /jwks keys, read in-process), issuer, expiry,
// and audience = this server's /mcp URL, so a token minted for any other
// server is refused. With no or a bad token, requireMcpAuth answers 401 with
//   WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find out where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const caller = await resolveCaller(claims as AccessTokenClaims);
    if (!caller) {
      // Valid token, but the user has left (or been removed from) the
      // company it was issued for. 403: signing in again won't help here.
      return Response.json(
        {
          jsonrpc: "2.0",
          error: { code: -32003, message: "You are no longer a member of the company this connection was made for. Reconnect and choose another company." },
          id: null,
        },
        { status: 403 },
      );
    }
    const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) });
  },
  { resource: `${env.BETTER_AUTH_URL}/mcp` },
);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const { pathname } = new URL(request.url);
    // Better Auth: its API (sign-in, OAuth authorize/token, JWKS) lives under
    // /api/auth, and the discovery documents MCP clients look for live at the
    // root: /.well-known/oauth-authorization-server and
    // /.well-known/oauth-protected-resource/mcp. The plugins answer both.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (pathname === "/mcp") return protectedMcp(request);
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
