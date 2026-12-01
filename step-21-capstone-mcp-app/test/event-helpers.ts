// Step 15: shared by the events tests: a sample order, quick reads of the
// events table, a poll, a captured queue, and a fake webhook receiver.
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import { modernRpc } from "./helpers";
import { withTestDb } from "./sales-db";
import type { TestUser } from "./users";
import { EVENTS_EXTENSION, type EventOccurrence, type PollResult } from "../src/sales/events";
import { signature, type EventMessage } from "../src/sales/webhooks";

export const ORDER = { customer_email: "orders@alnoor-mart.pk", order_date: "2026-11-20", items: [{ sku: "OIL-CAN-5", quantity: 3 }, { sku: "TEA-GRN-25", quantity: 10 }] };
export const ORDER_TOTAL = 3 * 2690 + 10 * 380;

export const eventsOf = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ name: string; event_id: string; data: Record<string, unknown> }>("SELECT name, event_id, data FROM events WHERE org_id = $1 ORDER BY seq", [orgId])).rows);

export const setTarget = (orgId: string, target: number) =>
  withTestDb((db) =>
    db.query(
      `INSERT INTO company_playbook (org_id, monthly_revenue_target, updated_by) VALUES ($1, $2, 'test')
       ON CONFLICT (org_id) DO UPDATE SET monthly_revenue_target = EXCLUDED.monthly_revenue_target`,
      [orgId, target],
    ),
  );

export const poll = (as: TestUser, cursor: string | null, name = "order.created") =>
  modernRpc<PollResult & { resultType: string }>("events/poll", { name, arguments: {}, cursor }, as, { extensions: { [EVENTS_EXTENSION]: {} } });

// The queue messages the tools send, captured instead of delivered (the
// local queue would otherwise run the consumer in the background).
export function captureQueue(): EventMessage[] {
  const sent: EventMessage[] = [];
  vi.spyOn(env.EVENTS, "send").mockImplementation(async (body) => {
    sent.push(body as EventMessage);
    return undefined as never;
  });
  vi.spyOn(env.EVENTS, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) sent.push(m.body as EventMessage);
    return undefined as never;
  });
  return sent;
}

// A webhook receiver that behaves like a careful client: answers the
// verification challenge, checks every signature, and (like the spec asks)
// ignores a delivery whose webhook-id it has already seen. It stands in for
// the network: fetch to its URL never leaves the test.
export interface Receiver {
  url: string;
  secret: string;
  echo: boolean; // answer the challenge correctly?
  status: number; // what to answer deliveries with
  challenges: number;
  deliveries: { webhookId: string; subscriptionId: string; validSignature: boolean; body: string }[];
  // Distinct events received (duplicates by webhook-id dropped).
  events: EventOccurrence[];
}

let receivers = 0;
const handlers = new Map<string, (init?: RequestInit) => Promise<Response>>();
const realFetch = globalThis.fetch;

export function receiver(host = `hooks-${receivers++}.example.com`): Receiver {
  const r: Receiver = {
    url: `https://${host}/stockroom`,
    secret: "whsec_" + btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))),
    echo: true,
    status: 200,
    challenges: 0,
    deliveries: [],
    events: [],
  };
  const seen = new Set<string>();
  handlers.set(r.url, async (init) => {
    const headers = new Headers(init?.headers);
    const body = String(init?.body ?? "");
    const webhookId = headers.get("webhook-id") ?? "";
    const timestamp = Number(headers.get("webhook-timestamp"));
    const validSignature = headers.get("webhook-signature") === (await signature(r.secret, webhookId, timestamp, body));
    const parsed = JSON.parse(body) as { type?: string; challenge?: string } & EventOccurrence;
    if (parsed.type === "verification") {
      r.challenges++;
      if (!validSignature) return new Response("bad signature", { status: 401 });
      return Response.json({ challenge: r.echo ? parsed.challenge : "wrong" });
    }
    r.deliveries.push({ webhookId, subscriptionId: headers.get("X-MCP-Subscription-Id") ?? "", validSignature, body });
    if (r.status >= 300) return new Response("down", { status: r.status });
    if (validSignature && !seen.has(webhookId)) {
      seen.add(webhookId);
      r.events.push(parsed);
    }
    return new Response(null, { status: 204 });
  });
  // One fetch stand-in for every receiver: it routes by URL and lets every
  // other request through. Installed again on each call because a test's
  // mocks are reset between tests; the URLs are unique, so the shared map
  // never sends one test's letters to another test's receiver.
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const handler = [...handlers.entries()].find(([prefix]) => url.startsWith(prefix))?.[1];
    return handler ? handler(init) : realFetch(input, init);
  });
  return r;
}
