import { env, exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";

// What a tools/call reply looks like, as far as these tests care.
interface ToolCallReply {
  id: number;
  result?: {
    content: { type: string; text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

let nextId = 1;

// Sends one tools/call request straight to the Worker's fetch handler, the
// same way a client would over HTTP. Each call is a separate request, so if
// a note survives from one call to the next it can only have come from KV.
async function callTool(name: string, args: Record<string, unknown>): Promise<ToolCallReply> {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  expect(response.status).toBe(200);

  // The handler may answer as plain JSON or as a one-message event stream.
  // In a stream, the JSON-RPC reply is the line that starts with "data: ".
  const body = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (body.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice("data: ".length)
    : body;
  return JSON.parse(json) as ToolCallReply;
}

// Sends tools/list, the request a client makes to learn what the server offers.
async function listTools(): Promise<{ name: string; annotations?: Record<string, boolean>; outputSchema?: unknown }[]> {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method: "tools/list", params: {} }),
    }),
  );
  const body = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (body.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice("data: ".length)
    : body;
  return (JSON.parse(json) as { result: { tools: [] } }).result.tools;
}

describe("what the host sees", () => {
  it("marks reads as read-only, delete as destructive, and gives every tool an output schema", async () => {
    const tools = Object.fromEntries((await listTools()).map((t) => [t.name, t]));
    expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    expect(tools.list_notes?.annotations?.readOnlyHint).toBe(true);
    expect(tools.get_note?.annotations?.readOnlyHint).toBe(true);
    expect(tools.create_note?.annotations?.readOnlyHint).toBe(false);
    expect(tools.create_note?.annotations?.destructiveHint).toBe(false);
    expect(tools.delete_note?.annotations?.destructiveHint).toBe(true);
    for (const tool of Object.values(tools)) expect(tool.outputSchema).toBeDefined();
  });
});

describe("notes tools", () => {
  it("creates, reads, lists and deletes a note across separate requests", async () => {
    const created = await callTool("create_note", {
      title: "Karachi Foods: price list by Friday",
      body: "Called Ali. He wants the new price list on Friday.",
    });
    expect(created.result?.isError).toBeFalsy();
    const id = created.result?.structuredContent?.id as string;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);

    const read = await callTool("get_note", { id });
    expect(read.result?.structuredContent?.body).toBe("Called Ali. He wants the new price list on Friday.");

    const listed = await callTool("list_notes", {});
    const ids = (listed.result?.structuredContent?.notes as { id: string }[]).map((n) => n.id);
    expect(ids).toContain(id);

    const deleted = await callTool("delete_note", { id });
    expect(deleted.result?.structuredContent).toEqual({ id, deleted: true });

    // Gone: a second read is a recoverable error that points to list_notes.
    const again = await callTool("get_note", { id });
    expect(again.result?.isError).toBe(true);
    expect(again.result?.content[0]?.text).toContain("list_notes");
  });

  it("keeps every note when 20 are created at the same time", async () => {
    // With one key per note, concurrent writes cannot overwrite each other.
    // (With all notes in one key, some of these would be lost.)
    const replies = await Promise.all(
      Array.from({ length: 20 }, (_, i) => callTool("create_note", { title: `Note ${i}`, body: `Body ${i}` })),
    );
    const ids = new Set(replies.map((r) => r.result?.structuredContent?.id));
    expect(ids.size).toBe(20);

    const listed = await callTool("list_notes", { limit: 50 });
    const listedIds = new Set((listed.result?.structuredContent?.notes as { id: string }[]).map((n) => n.id));
    for (const id of ids) expect(listedIds.has(id as string)).toBe(true);
  });

  it("returns bad input as a tool error the model can read and fix", async () => {
    // The SDK checks the schema before our code runs, and replies with
    // isError (not a protocol error), so the model sees what was wrong.
    const badCreate = await callTool("create_note", { title: "", body: "x" });
    const badGet = await callTool("get_note", { id: "note-1" });
    expect(badCreate.result?.isError).toBe(true);
    expect(badCreate.result?.content[0]?.text).toContain("title");
    expect(badGet.result?.isError).toBe(true);
    expect(badGet.result?.content[0]?.text).toContain("UUID");
  });

  it("says a note is missing instead of failing, for both get and delete", async () => {
    const missing = crypto.randomUUID();
    for (const tool of ["get_note", "delete_note"]) {
      const reply = await callTool(tool, { id: missing });
      expect(reply.result?.isError).toBe(true);
      expect(reply.result?.content[0]?.text).toContain("list_notes");
    }
  });
});

describe("when KV itself fails", () => {
  afterEach(() => vi.restoreAllMocks());

  it("returns a calm, retryable error instead of crashing", async () => {
    vi.spyOn(env.NOTES, "list").mockRejectedValue(new Error("KV GET failed: 503 internal detail"));
    const reply = await callTool("list_notes", {});
    expect(reply.error).toBeUndefined();
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Try the same call again");
    // The internal error text stays in our logs, not in front of the model.
    expect(reply.result?.content[0]?.text).not.toContain("503");
  });
});
