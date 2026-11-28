import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool, me, rpc } from "./helpers";

interface ResourceList {
  resources: { uri: string; name: string; mimeType?: string; annotations?: { lastModified?: string } }[];
}
interface ReadResult {
  contents: { uri: string; mimeType?: string; text?: string }[];
}

async function createNote(title: string, body: string): Promise<string> {
  const reply = await callTool("create_note", { title, body });
  return reply.result?.structuredContent?.id as string;
}

// server/discover is the 2026-07-28 way to ask what a server can do. It only
// exists on the new protocol, so this request carries the new headers and the
// per-request _meta envelope (the other tests use the older request shape,
// which the handler also accepts).
async function discover() {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2026-07-28",
        "mcp-method": "server/discover",
        authorization: `Bearer ${(await me()).token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "server/discover",
        params: {
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    }),
  );
  return ((await response.json()) as { result: { capabilities: Record<string, Record<string, boolean>> } }).result;
}

describe("notes as resources", () => {
  it("tells clients it has resources whose list can change", async () => {
    // listChanged: true is what lets a client open subscriptions/listen for
    // resource list changes. The notice itself is checked by hand with curl
    // (NOTES.md), because the test runner can't read one request's stream
    // from another request.
    const { capabilities } = await discover();
    expect(capabilities.resources).toEqual({ listChanged: true });
  });

  it("offers one template, note://{id}", async () => {
    const templates = await rpc<{ resourceTemplates: { uriTemplate: string; mimeType?: string }[] }>("resources/templates/list");
    expect(templates.result?.resourceTemplates).toEqual([
      expect.objectContaining({ uriTemplate: "note://{id}", mimeType: "text/plain" }),
    ]);
  });

  it("lists a new note as a resource and reads back its text", async () => {
    const id = await createNote("Lahore Traders: wants a demo", "Spoke to Sana. Demo next Tuesday at 3pm.");

    const listed = await rpc<ResourceList>("resources/list");
    const entry = listed.result?.resources.find((r) => r.uri === `note://${id}`);
    expect(entry).toMatchObject({ name: "Lahore Traders: wants a demo", mimeType: "text/plain" });
    expect(entry?.annotations?.lastModified).toBeTruthy();

    const read = await rpc<ReadResult>("resources/read", { uri: `note://${id}` });
    const content = read.result?.contents[0];
    expect(content?.uri).toBe(`note://${id}`);
    expect(content?.text).toContain("Lahore Traders: wants a demo");
    expect(content?.text).toContain("Demo next Tuesday at 3pm.");
  });

  it("drops a deleted note from the list, and reading it is a not-found error", async () => {
    const id = await createNote("Temporary", "Delete me.");
    await callTool("delete_note", { id });

    const listed = await rpc<ResourceList>("resources/list");
    expect(listed.result?.resources.some((r) => r.uri === `note://${id}`)).toBe(false);

    // The spec: a missing resource is error -32602 with the URI in data,
    // never an empty contents array.
    const read = await rpc<ReadResult>("resources/read", { uri: `note://${id}` });
    expect(read.result).toBeUndefined();
    expect(read.error?.code).toBe(-32602);
    expect(read.error?.data).toEqual({ uri: `note://${id}` });
    expect(read.error?.message).toContain("list_notes");
  });

  it("treats a URI that cannot be a note as not found, without asking KV", async () => {
    const read = await rpc<ReadResult>("resources/read", { uri: "note://not-a-uuid" });
    expect(read.error?.code).toBe(-32602);
    expect(read.error?.data).toEqual({ uri: "note://not-a-uuid" });
  });
});
