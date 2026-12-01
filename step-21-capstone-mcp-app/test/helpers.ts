import { exports } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { userState } from "../src/sales/user-state";
import { expect } from "vitest";
import { newUser, type TestUser } from "./users";

// Shared by every test file: sends one JSON-RPC request straight to the
// Worker's fetch handler, the same way a client would over HTTP. Each call is
// a separate request, so anything that survives from one call to the next can
// only have come from KV.

export interface RpcReply<T = Record<string, unknown>> {
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: Record<string, unknown> };
}

export interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

let nextId = 1;

// The user a test file acts as unless it passes another. Created on first use.
let defaultUser: Promise<TestUser> | undefined;
export const me = () => (defaultUser ??= newUser("me"));

export async function rpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  as?: TestUser,
): Promise<RpcReply<T>> {
  const user = as ?? (await me());
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    }),
  );
  expect(response.status).toBe(200);

  // The handler may answer as plain JSON or as a one-message event stream.
  // In a stream, the JSON-RPC reply is the line that starts with "data: ".
  const body = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (body.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice("data: ".length)
    : body;
  return JSON.parse(json) as RpcReply<T>;
}

export const callTool = (name: string, args: Record<string, unknown>, as?: TestUser) =>
  rpc<ToolResult>("tools/call", { name, arguments: args }, as);

// Step 10: the same request in the 2026-07-28 protocol, as Claude and ChatGPT
// send it: the version in a header and in the request's _meta envelope. Only
// these requests get the cache fields (ttlMs, cacheScope) on skill results;
// rpc() above speaks the older revision, which has no such fields.
export async function modernRpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  as?: TestUser,
  // Step 14: what the client says it supports on this request, e.g.
  // { extensions: { "io.modelcontextprotocol/tasks": {} } }.
  clientCapabilities: Record<string, unknown> = {},
): Promise<RpcReply<T>> {
  const user = as ?? (await me());
  const response = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${user.token}`,
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        // Streamable HTTP routing header: the tool name, or the task ID for
        // tasks/* (the Tasks spec requires it).
        ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : typeof params.taskId === "string" ? { "Mcp-Name": params.taskId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: nextId++,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "stockroom-tests", version: "1.0.0" },
            "io.modelcontextprotocol/clientCapabilities": clientCapabilities,
          },
        },
      }),
    }),
  );
  // 200, or 400 for a request the SDK refuses before any handler runs (for
  // example -32021, a capability the client didn't declare): both carry a
  // JSON-RPC reply.
  expect([200, 400]).toContain(response.status);
  const body = await response.text();
  const json = response.headers.get("content-type")?.includes("text/event-stream")
    ? (body.split("\n").find((line) => line.startsWith("data: ")) ?? "").slice("data: ".length)
    : body;
  return JSON.parse(json) as RpcReply<T>;
}

// Step 11: a full write bucket again for a test user. Tests that are NOT
// about the rate limit make many changes in a few milliseconds, exactly like
// the runaway script the limit stops, so they start each test with a fresh
// bucket instead of a bigger limit (the limit under test stays the real one).
export async function refillWrites(...users: { orgId: string; userId: string }[]): Promise<void> {
  await Promise.all(users.map((u) => runInDurableObject(userState(u), (_i, state) => state.storage.delete("writes"))));
}

// Step 16: a destructive tool asks first (src/platform/confirm.ts). These tests speak
// the older protocol revision, which carries no elicitation capability, so
// the server answers with the two-call fallback: a confirmation_code and what
// to type. This helper plays a user who agrees: it sends the code back with
// the text the question asked for. When no question comes back (a member
// refused, nothing to remove), it returns the first answer unchanged.
export async function callConfirmed(name: string, args: Record<string, unknown>, as?: TestUser): Promise<RpcReply<ToolResult>> {
  const first = await callTool(name, args, as);
  const text = first.result?.content?.[0]?.text ?? "";
  const code = /confirmation_code: "([^"]+)"/.exec(text)?.[1];
  if (!code) return first;
  const typed = /Ask them to type (.+?) to confirm\./.exec(text)?.[1];
  return callTool(name, { ...args, confirmation_code: code, ...(typed !== undefined && { confirm_text: typed }) }, as);
}
