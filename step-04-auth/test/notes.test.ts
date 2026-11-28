import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callTool, me, rpc } from "./helpers";

// Sends tools/list, the request a client makes to learn what the server offers.
async function listTools() {
  const reply = await rpc<{ tools: { name: string; annotations?: Record<string, boolean>; outputSchema?: unknown }[] }>("tools/list");
  return reply.result?.tools ?? [];
}

describe("what the host sees", () => {
  it("marks reads as read-only, delete as destructive, and gives every tool an output schema", async () => {
    const tools = Object.fromEntries((await listTools()).map((t) => [t.name, t]));
    expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
    expect(tools.list_company_members?.annotations?.readOnlyHint).toBe(true);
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

describe("tags", () => {
  it("saves cleaned-up tags and lists only the notes with a tag", async () => {
    const tagged = await callTool("create_note", {
      title: "Karachi Foods: wants a discount",
      body: "Ali asked for 5% off orders over 100 cartons.",
      tags: ["Karachi-Foods", "pricing", "pricing"],
    });
    expect(tagged.result?.structuredContent?.tags).toEqual(["karachi-foods", "pricing"]);
    const untagged = await callTool("create_note", { title: "Untagged", body: "No tags here." });
    expect(untagged.result?.structuredContent?.tags).toEqual([]);

    const listed = await callTool("list_notes", { limit: 50, tag: "karachi-foods" });
    const notes = listed.result?.structuredContent?.notes as { id: string; tags: string[] }[];
    expect(notes.map((n) => n.id)).toContain(tagged.result?.structuredContent?.id);
    expect(notes.every((n) => n.tags.includes("karachi-foods"))).toBe(true);

    // limit 50 covers every note this test file saves, so this is the last page.
    const none = await callTool("list_notes", { limit: 50, tag: "no-such-tag" });
    expect(none.result?.content[0]?.text).toContain("No notes are tagged no-such-tag");
  });

  it("reads a note saved before tags existed as having no tags", async () => {
    const id = crypto.randomUUID();
    const { orgId, userId } = await me();
    await env.NOTES.put(
      `org:${orgId}:user:${userId}:note:${id}`,
      JSON.stringify({ id, title: "Old note", body: "From step 02.", createdAt: "2026-11-27T00:00:00.000Z" }),
      { metadata: { title: "Old note", createdAt: "2026-11-27T00:00:00.000Z" } },
    );
    const read = await callTool("get_note", { id });
    expect(read.result?.structuredContent?.tags).toEqual([]);
  });

  it("rejects more than 5 tags, or a tag with spaces", async () => {
    const tooMany = await callTool("create_note", { title: "t", body: "b", tags: ["a", "b", "c", "d", "e", "f"] });
    const spaces = await callTool("create_note", { title: "t", body: "b", tags: ["karachi foods"] });
    expect(tooMany.result?.isError).toBe(true);
    expect(spaces.result?.isError).toBe(true);
    expect(spaces.result?.content[0]?.text).toContain("lowercase letters, digits or dashes");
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
