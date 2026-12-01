// Step 15: business events. What must hold:
// - the server announces the Events extension and lists the two event types;
// - create_order writes order.created in the order's own transaction (the
//   outbox): a refused order writes no event, a duplicate order no new one;
// - after the commit the tool hands the event to the queue, and a queue
//   that is down never fails the order;
// - sales.threshold_reached fires once, the first time a month reaches the
//   company's target, and never again that month;
// - events/poll: no cursor = "from now", then only what came after the
//   cursor; a cursor we never issued resets with truncated: true;
// - webhooks: subscribe verifies the URL first (challenge echo), refuses
//   http and internal addresses, and deliveries are signed (Standard
//   Webhooks) with the event's ID as webhook-id;
// - push and unknown event names get the spec's errors.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, modernRpc, refillWrites, type ToolResult } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { EVENTS_EXTENSION, type EventOccurrence, type PollResult } from "../src/sales/events";
import { consumeEvents, deliver, fanOut, signature, webhookIdFor, type EventMessage } from "../src/sales/webhooks";
import { captureQueue, eventsOf, ORDER, ORDER_TOTAL, poll, receiver, setTarget, type Receiver } from "./event-helpers";

let admin: TestUser;
let sent: EventMessage[];
beforeEach(async () => {
  admin = await newUser("events-admin");
  await seedCompany(admin.orgId);
  await refillWrites(admin);
  sent = captureQueue();
});
afterEach(() => vi.restoreAllMocks());

describe("announcing Events", () => {
  it("server/discover lists the extension, events/list the two types with poll and webhook", async () => {
    const discover = await modernRpc<{ capabilities: { extensions?: Record<string, unknown> } }>("server/discover", {}, admin);
    expect(discover.result!.capabilities.extensions).toHaveProperty(EVENTS_EXTENSION);
    const list = await modernRpc<{ events: { name: string; delivery: string[]; payloadSchema: unknown }[] }>("events/list", {}, admin);
    expect(list.result!.events.map((e) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const e of list.result!.events) expect(e.delivery).toEqual(["poll", "webhook"]);
  });
});

describe("the outbox: create_order writes its event in the same transaction", () => {
  it("a new order writes one order.created with small data, then hands it to the queue", async () => {
    const result = (await callTool("create_order", ORDER, admin)).result as ToolResult;
    expect(result.isError).toBeUndefined();
    const order = result.structuredContent as { order_number: string };
    const events = await eventsOf(admin.orgId);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ name: "order.created", data: { order_number: order.order_number, order_date: "2026-11-20", customer: "Al-Noor Mart", total: ORDER_TOTAL, currency: "PKR" } });
    expect(events[0]!.event_id).toMatch(/^evt_[0-9a-f-]{36}$/);
    // No personal data in the payload: no email, no phone.
    expect(JSON.stringify(events[0]!.data)).not.toMatch(/@|\+92/);
    // After the commit: one fan-out message with the event and the tenant envelope.
    expect(sent).toEqual([{ kind: "fanout", tenant: { orgId: admin.orgId, userId: admin.userId, requestId: expect.any(String) }, eventIds: [events[0]!.event_id] }]);
  });

  it("a refused order (unknown SKU) rolls back: no order, no event, nothing queued", async () => {
    const result = (await callTool("create_order", { ...ORDER, items: [{ sku: "NO-SUCH-1", quantity: 1 }] }, admin)).result as ToolResult;
    expect(result.isError).toBe(true);
    expect(await eventsOf(admin.orgId)).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("the same order again (caught as a duplicate) makes no new event", async () => {
    await callTool("create_order", ORDER, admin);
    const again = (await callTool("create_order", ORDER, admin)).result as ToolResult;
    expect(again.structuredContent).toMatchObject({ duplicate: true });
    expect(await eventsOf(admin.orgId)).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("a queue that is down never fails the order: the event is saved and poll still sees it", async () => {
    vi.mocked(env.EVENTS.send).mockRejectedValue(new Error("queue unavailable"));
    const start = (await poll(admin, null)).result!.cursor;
    const result = (await callTool("create_order", ORDER, admin)).result as ToolResult;
    expect(result.isError).toBeUndefined();
    expect((await poll(admin, start)).result!.events).toHaveLength(1);
  });
});

describe("sales.threshold_reached", () => {
  it("fires once, the first time the month reaches the company's target", async () => {
    await setTarget(admin.orgId, 1);
    await callTool("create_order", ORDER, admin);
    await callTool("create_order", { ...ORDER, items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, admin);
    const names = (await eventsOf(admin.orgId)).map((e) => e.name);
    // order, threshold, order: the second order is past the target already.
    expect(names).toEqual(["order.created", "sales.threshold_reached", "order.created"]);
    const reached = (await eventsOf(admin.orgId))[1]!;
    expect(reached.data).toMatchObject({ month: "2026-11", threshold: 1, currency: "PKR" });
    expect(reached.data.total as number).toBeGreaterThanOrEqual(ORDER_TOTAL);
  });

  it("does not fire with no target, nor below it", async () => {
    await callTool("create_order", ORDER, admin);
    await setTarget(admin.orgId, 999_999_999);
    await callTool("create_order", { ...ORDER, items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, admin);
    expect((await eventsOf(admin.orgId)).map((e) => e.name)).toEqual(["order.created", "order.created"]);
  });
});

describe("events/poll", () => {
  it("no cursor means from now; then exactly what came after the cursor, in order", async () => {
    await callTool("create_order", ORDER, admin); // before the first poll: not replayed
    const first = (await poll(admin, null)).result!;
    expect(first).toMatchObject({ resultType: "complete", events: [], truncated: false, hasMore: false });
    await callTool("create_order", { ...ORDER, items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, admin);
    await callTool("create_order", { ...ORDER, items: [{ sku: "OIL-CAN-5", quantity: 2 }] }, admin);
    const second = (await poll(admin, first.cursor)).result!;
    expect(second.events.map((e: EventOccurrence) => e.name)).toEqual(["order.created", "order.created"]);
    expect(second.events[0]!.timestamp).toMatch(/Z$/);
    // Polling again from the new cursor: nothing new.
    expect((await poll(admin, second.cursor)).result!.events).toEqual([]);
    // A poll for the other event type, from the same start, finds nothing.
    expect((await poll(admin, first.cursor, "sales.threshold_reached")).result!.events).toEqual([]);
  });

  it("maxAgeMs skips events older than asked, and says so with truncated: true", async () => {
    const start = (await poll(admin, null)).result!.cursor;
    await callTool("create_order", ORDER, admin);
    // Make the event an hour old, then ask for at most the last minute.
    await withTestDb((db) => db.query("UPDATE events SET occurred_at = now() - interval '1 hour' WHERE org_id = $1", [admin.orgId]));
    const reply = await modernRpc<PollResult>("events/poll", { name: "order.created", arguments: {}, cursor: start, maxAgeMs: 60_000 }, admin);
    expect(reply.result).toMatchObject({ events: [], truncated: true });
  });

  it("a cursor we never issued resets to now with truncated: true (a gap, not an error)", async () => {
    const reply = (await poll(admin, "c1.999999999999")).result!;
    expect(reply).toMatchObject({ events: [], truncated: true });
    expect((await poll(admin, "garbage")).result!.truncated).toBe(true);
  });

  it("an unknown event name is NotFound (-32023); push is Unsupported (-32026)", async () => {
    expect((await poll(admin, null, "order.deleted")).error).toMatchObject({ code: -32023 });
    const push = await modernRpc("events/stream", { name: "order.created", arguments: {}, cursor: null }, admin);
    expect(push.error).toMatchObject({ code: -32026, data: { feature: "deliveryMode", value: "push" } });
    // Filters we don't offer are refused, not silently ignored.
    expect((await modernRpc("events/poll", { name: "order.created", arguments: { min_total: 5 }, cursor: null }, admin)).error).toMatchObject({ code: -32602 });
  });
});

describe("webhooks", () => {
  let hook: Receiver;
  beforeEach(() => {
    hook = receiver();
  });

  const subscribeTo = (r: Receiver, as = admin, name = "order.created", url = r.url) =>
    modernRpc<{ id: string; refreshBefore: string; cursor: string }>("events/subscribe", { name, arguments: {}, delivery: { mode: "webhook", url, secret: r.secret }, cursor: null, ttlMs: 3_600_000 }, as);

  // Runs the queue by hand: the fan-out message, then every delivery it made.
  async function runQueue(): Promise<void> {
    while (sent.length) {
      const body = sent.shift()!;
      if (body.kind === "fanout") await fanOut(body, async (m) => void sent.push(...m));
      else await deliver(body);
    }
  }

  it("subscribe verifies the URL first (the challenge is echoed), then returns a subscription", async () => {
    const reply = await subscribeTo(hook);
    expect(reply.result).toMatchObject({ resultType: "complete", truncated: false, deliveryStatus: { active: true, lastError: null } });
    expect(reply.result!.id).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(hook.challenges).toBe(1);
    // A refresh with the same secret is the same subscription, no new challenge.
    const again = await subscribeTo(hook);
    expect(again.result!.id).toBe(reply.result!.id);
    expect(hook.challenges).toBe(1);
  });

  it("a URL that doesn't echo the challenge is refused (-32027 challenge_failed) and not stored", async () => {
    hook.echo = false;
    const reply = await subscribeTo(hook);
    expect(reply.error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
    expect(await withTestDb(async (db) => (await db.query("SELECT 1 FROM event_subscriptions WHERE org_id = $1", [admin.orgId])).rowCount)).toBe(0);
  });

  it("http, IP addresses, internal names and bad secrets are refused before any request is sent", async () => {
    for (const url of ["https://localhost./x", "http://hooks.example.com/x", "https://10.0.0.1/x", "https://localhost/x", "https://metadata.internal/x", "https://user:pw@hooks.example.com/x"]) {
      expect((await subscribeTo(hook, admin, "order.created", url)).error, url).toMatchObject({ code: -32602 });
    }
    const badSecret = await modernRpc("events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: hook.url, secret: "whsec_short" } }, admin);
    expect(badSecret.error).toMatchObject({ code: -32602 });
    expect(hook.challenges).toBe(0);
  });

  it("a new order reaches the subscriber, signed, with the event ID as webhook-id", async () => {
    await subscribeTo(hook);
    await callTool("create_order", ORDER, admin);
    await runQueue();
    expect(hook.events).toHaveLength(1);
    const [delivery] = hook.deliveries;
    expect(delivery!.validSignature).toBe(true);
    // The letter's ID is per (subscription, event); the event's own ID is in the body.
    expect(delivery!.webhookId).toBe(webhookIdFor(delivery!.subscriptionId, hook.events[0]!.eventId));
    // No cursor in a webhook letter: we don't replay webhooks (catch up with events/poll).
    expect(hook.events[0]).toMatchObject({ name: "order.created", data: { total: ORDER_TOTAL }, cursor: null });
  });

  it("signatures follow Standard Webhooks (HMAC-SHA256 over id.timestamp.body)", async () => {
    // Known answer, computed independently of our code.
    const secret = "whsec_" + btoa("x".repeat(32));
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("x".repeat(32)), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("msg_1.1700000000.{}"));
    expect(await signature(secret, "msg_1", 1_700_000_000, "{}")).toBe(`v1,${btoa(String.fromCharCode(...new Uint8Array(mac)))}`);
  });

  it("a receiver that is down is retried by the queue; 410 Gone removes the subscription", async () => {
    await subscribeTo(hook);
    await callTool("create_order", ORDER, admin);
    const fanout = sent.shift()!;
    await fanOut(fanout as Extract<EventMessage, { kind: "fanout" }>, async (m) => void sent.push(...m));
    const delivery = sent.shift() as Extract<EventMessage, { kind: "deliver" }>;
    hook.status = 503;
    expect(await deliver(delivery)).toBe("retry");
    const [row] = await withTestDb(async (db) => (await db.query("SELECT last_error, failed_since FROM event_subscriptions WHERE org_id = $1", [admin.orgId])).rows);
    expect(row).toMatchObject({ last_error: "http_5xx", failed_since: expect.any(Date) });
    hook.status = 410;
    expect(await deliver(delivery)).toBe("gone");
    expect(await withTestDb(async (db) => (await db.query("SELECT 1 FROM event_subscriptions WHERE org_id = $1", [admin.orgId])).rowCount)).toBe(0);
  });

  it("the queue consumer acks a delivery and retries a failure (fake batch, real consumer)", async () => {
    await subscribeTo(hook);
    await callTool("create_order", ORDER, admin);
    await fanOut(sent.shift() as Extract<EventMessage, { kind: "fanout" }>, async (m) => void sent.push(...m));
    const body = sent.shift()!;
    const message = { body, attempts: 1, ack: vi.fn(), retry: vi.fn() };
    await consumeEvents({ queue: "stockroom-inventory-events", messages: [message] } as unknown as MessageBatch<EventMessage>);
    expect(message.ack).toHaveBeenCalled();
    hook.status = 500;
    const failing = { body, attempts: 2, ack: vi.fn(), retry: vi.fn() };
    await consumeEvents({ queue: "stockroom-inventory-events", messages: [failing] } as unknown as MessageBatch<EventMessage>);
    expect(failing.retry).toHaveBeenCalledWith({ delaySeconds: 120 });
  });

  it("the secret is stored sealed, never as the client sent it", async () => {
    await subscribeTo(hook);
    const [row] = await withTestDb(async (db) => (await db.query<{ secret_sealed: string }>("SELECT secret_sealed FROM event_subscriptions WHERE org_id = $1", [admin.orgId])).rows);
    expect(row!.secret_sealed).toMatch(/^v1\./);
    expect(row!.secret_sealed).not.toContain(hook.secret.slice(6));
  });

  it("asking for replay from an old cursor is answered honestly: truncated (we don't replay webhooks)", async () => {
    const start = (await poll(admin, null)).result!.cursor;
    await callTool("create_order", ORDER, admin);
    const reply = await modernRpc<{ truncated: boolean }>("events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: hook.url, secret: hook.secret }, cursor: start }, admin);
    expect(reply.result!.truncated).toBe(true);
  });

  it("the same event to two subscriptions is two letters with two webhook-ids", async () => {
    const other = receiver();
    await subscribeTo(hook);
    await subscribeTo(other);
    await callTool("create_order", ORDER, admin);
    await runQueue();
    expect(hook.deliveries).toHaveLength(1);
    expect(other.deliveries).toHaveLength(1);
    expect(hook.deliveries[0]!.webhookId).not.toBe(other.deliveries[0]!.webhookId);
    expect(hook.events[0]!.eventId).toBe(other.events[0]!.eventId);
  });

  it("unsubscribe stops it; unsubscribing again is NotFound", async () => {
    await subscribeTo(hook);
    const off = () => modernRpc("events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url: hook.url } }, admin);
    expect((await off()).result).toMatchObject({ resultType: "complete" });
    expect((await off()).error).toMatchObject({ code: -32023 });
  });
});
