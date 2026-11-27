import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// What a tools/call reply looks like, as far as this test cares.
interface ToolCallReply {
  id: number;
  result?: {
    content: { type: string; text: string }[];
    structuredContent?: { greeting: string };
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

// Sends one tools/call request for `greet` straight to the Worker's fetch
// handler, the same way a client would over HTTP.
async function callGreet(id: number, name: string): Promise<ToolCallReply> {
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "greet", arguments: { name } },
      }),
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

describe("the server keeps no state between requests", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Customer-${i + 1}`);

    // Promise.all starts all 20 before any has finished, so they overlap.
    const replies = await Promise.all(names.map((name, i) => callGreet(i + 1, name)));

    replies.forEach((reply, i) => {
      const name = names[i];
      // Each reply carries the id of its own request...
      expect(reply.id).toBe(i + 1);
      expect(reply.error).toBeUndefined();
      expect(reply.result?.isError).toBeFalsy();
      // ...and its own name, in both the text and the structured content.
      expect(reply.result?.structuredContent?.greeting).toBe(`Hello, ${name}! Welcome to Stockroom.`);
      expect(reply.result?.content[0]?.text).toContain(name);
    });

    // No name was lost or repeated across the 20 replies.
    const greetings = new Set(replies.map((reply) => reply.result?.structuredContent?.greeting));
    expect(greetings.size).toBe(20);
  });
});
