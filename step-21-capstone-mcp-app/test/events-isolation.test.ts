// Step 15, prompt 6: events never cross companies, and a duplicate delivery
// does no harm. What must hold:
// - list_recent_events and events/poll show a company only its own events,
//   on the shared tier (row-level security) and across tiers (Indus has its
//   own database), even when a company passes another company's cursor;
// - a webhook subscriber in company B never receives company A's events;
// - a subscriber removed from the company gets nothing more, and the
//   subscription is deleted at the next delivery (authority at run time);
// - another company can't remove (or even find) your subscription;
// - at-least-once delivery: the queue may run the same message twice; every
//   copy carries the same webhook-id and eventId, and a receiver that
//   remembers IDs keeps one event (and the threshold is written once).
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, modernRpc, refillWrites, type ToolResult } from "./helpers";
import { seedCompany, setTier } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { captureQueue, eventsOf, ORDER, poll, receiver, setTarget, type Receiver } from "./event-helpers";
import { deliver, fanOut, type EventMessage } from "../src/sales/webhooks";

type Recent = { events: { event_id: string; name: string; data: Record<string, unknown>; next_action: { tool: string } }[] };
const recent = async (as: TestUser) => ((await callTool("list_recent_events", {}, as)).result as ToolResult).structuredContent as Recent;

let alpha: TestUser;
let bravo: TestUser;
let sent: EventMessage[];
beforeEach(async () => {
  alpha = await newUser("ev-alpha");
  bravo = await newUser("ev-bravo");
  await seedCompany(alpha.orgId);
  await seedCompany(bravo.orgId);
  await refillWrites(alpha, bravo);
  sent = captureQueue();
});
afterEach(() => vi.restoreAllMocks());

const subscribe = (as: TestUser, hook: Receiver, name = "order.created") =>
  modernRpc<{ id: string }>("events/subscribe", { name, arguments: {}, delivery: { mode: "webhook", url: hook.url, secret: hook.secret }, cursor: null }, as);

async function runQueue(): Promise<void> {
  while (sent.length) {
    const body = sent.shift()!;
    if (body.kind === "fanout") await fanOut(body, async (m) => void sent.push(...m));
    else await deliver(body);
  }
}

describe("tenant isolation", () => {
  it("list_recent_events: each company sees only its own events", async () => {
    await callTool("create_order", ORDER, alpha);
    const mine = await recent(alpha);
    expect(mine.events).toHaveLength(1);
    expect(mine.events[0]).toMatchObject({ name: "order.created", next_action: { tool: "list_orders" } });
    expect((await recent(bravo)).events).toEqual([]);
  });

  it("events/poll: another company's cursor only ever means a place in YOUR stream", async () => {
    const before = (await poll(alpha, null)).result!.cursor;
    await callTool("create_order", ORDER, alpha);
    const alphaSees = (await poll(alpha, before)).result!;
    expect(alphaSees.events).toHaveLength(1);
    // Bravo replays Alpha's cursors: nothing of Alpha's comes back, ever.
    for (const cursor of [before, alphaSees.cursor, "c1.0"]) {
      expect((await poll(bravo, cursor)).result!.events, cursor).toEqual([]);
    }
  });

  it("across tiers: Indus (its own database) and Alpha never see each other's events", async () => {
    const indus = await newUser("ev-indus");
    await setTier(indus.orgId, "dedicated");
    await seedCompany(indus.orgId, "indus");
    await refillWrites(indus);
    await callTool("create_order", ORDER, indus);
    await callTool("create_order", ORDER, alpha);
    const indusEvents = (await recent(indus)).events;
    const alphaEvents = (await recent(alpha)).events;
    expect(indusEvents).toHaveLength(1);
    expect(alphaEvents).toHaveLength(1);
    expect(indusEvents[0]!.event_id).not.toBe(alphaEvents[0]!.event_id);
    expect(await eventsOf(indus.orgId)).toEqual([]); // not in the shared database at all
  });

  it("webhooks: Bravo's subscriber never receives Alpha's order", async () => {
    const alphaHook = receiver();
    const bravoHook = receiver();
    expect((await subscribe(alpha, alphaHook)).result).toBeDefined();
    expect((await subscribe(bravo, bravoHook)).result).toBeDefined();
    await callTool("create_order", ORDER, alpha);
    await runQueue();
    expect(alphaHook.events).toHaveLength(1);
    expect(bravoHook.deliveries).toEqual([]);
  });

  it("a subscriber removed from the company gets nothing more, and the subscription is deleted", async () => {
    const colleague = await joinCompany(await newUser("ev-colleague"), alpha.orgId, "member");
    const hook = receiver();
    expect((await subscribe(colleague, hook)).result).toBeDefined();
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(colleague.userId, alpha.orgId).run();
    await callTool("create_order", ORDER, alpha);
    const fanout = sent.shift() as Extract<EventMessage, { kind: "fanout" }>;
    await fanOut(fanout, async (m) => void sent.push(...m));
    expect(await deliver(sent.shift() as Extract<EventMessage, { kind: "deliver" }>)).toBe("subscriber_gone");
    expect(hook.deliveries).toEqual([]);
    expect((await recent(alpha)).events).toHaveLength(1); // the event itself stands
  });

  it("another company can't remove your subscription (it looks like none exists)", async () => {
    const hook = receiver();
    await subscribe(alpha, hook);
    const fromBravo = await modernRpc("events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url: hook.url } }, bravo);
    expect(fromBravo.error).toMatchObject({ code: -32023 });
    await callTool("create_order", ORDER, alpha);
    await runQueue();
    expect(hook.events).toHaveLength(1); // still subscribed
  });
});

describe("duplicates do no harm", () => {
  it("the queue running the same messages twice: same webhook-id, the receiver keeps one event", async () => {
    const hook = receiver();
    await subscribe(alpha, hook);
    await callTool("create_order", ORDER, alpha);
    const fanout = sent.shift()!;
    // At-least-once: the fan-out runs twice, and so does each delivery.
    sent.push(fanout, fanout);
    await runQueue();
    expect(hook.deliveries).toHaveLength(2);
    expect(new Set(hook.deliveries.map((d) => d.webhookId)).size).toBe(1);
    expect(hook.events).toHaveLength(1);
  });

  it("the same event is the same ID everywhere: webhook, poll and list_recent_events", async () => {
    const hook = receiver();
    await subscribe(alpha, hook);
    const start = (await poll(alpha, null)).result!.cursor;
    await callTool("create_order", ORDER, alpha);
    await runQueue();
    const viaPoll = (await poll(alpha, start)).result!.events[0]!.eventId;
    const viaTool = (await recent(alpha)).events[0]!.event_id;
    expect(hook.events[0]!.eventId).toBe(viaPoll);
    expect(viaTool).toBe(viaPoll);
  });

  it("two orders crossing the target together write ONE threshold event", async () => {
    await setTarget(alpha.orgId, 1);
    await Promise.all([callTool("create_order", ORDER, alpha), callTool("create_order", { ...ORDER, items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, alpha)]);
    const names = (await eventsOf(alpha.orgId)).map((e) => e.name);
    expect(names.filter((n) => n === "sales.threshold_reached")).toHaveLength(1);
    expect(names.filter((n) => n === "order.created")).toHaveLength(2);
  });
});
