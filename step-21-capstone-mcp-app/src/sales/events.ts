// Step 15: business events (the MCP Events extension, io.modelcontextprotocol/events).
//
// Until now the model only learned something when it asked. An event is the
// server saying "this just happened" to whoever subscribed: a doorbell
// instead of checking the door every hour.
//
// How it fits together (DISCUSSION.md, prompt 2):
//
//   create_order ──(same transaction)──> orders + events row   (the outbox)
//         │
//         └─ after commit: one queue message ──> webhook deliveries (src/sales/webhooks.ts)
//
//   events/poll and list_recent_events read the events table directly.
//
// The outbox is the important part: the order and its announcement are
// saved together or not at all, so there is never an order nobody hears
// about, nor an announcement of an order that rolled back. Delivery happens
// afterwards, from the saved row, as many times as needed; every delivery of
// one event carries the same eventId, so a client that gets it twice can
// ignore the copy.
//
// Spec: https://github.com/modelcontextprotocol/ext-events (Beta,
// specification/beta/events/events.mdx). SDK 2.4.0 has no Events helper, so
// the events/* methods are registered by hand (registerEvents below).
import type { TenantRoute, TenantTx } from "../platform/db";
import { forTenant } from "../platform/db";

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";

export const EVENT_NAMES = ["order.created", "sales.threshold_reached"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

// ---------------------------------------------------------------- payloads ---
// Small on purpose (book lesson 17.7): IDs and numbers a model can act on,
// never the full record and never personal data. The customer is the
// business name the company sells to (as in list_orders), never an email or
// phone number. For anything more, the model calls the normal tools, which
// check the caller's permissions again; receiving an event authorizes
// nothing (spec: "Authorization at action time").

// order.created: a person recorded an order (create_order, the order form,
// submit_order_draft). Not sent for bulk imports: those are past orders, and
// hundreds of "new order" bells for last year's history would be noise.
export interface OrderCreatedData {
  order_number: string; // "SO-1180"
  order_date: string; // YYYY-MM-DD
  customer: string; // the customer's business name
  total: number;
  currency: string;
}

// sales.threshold_reached: this month's sales reached the company's monthly
// revenue target (company_playbook.monthly_revenue_target, set by an admin
// with update_company_playbook). Sent at most once per company per month.
export interface ThresholdReachedData {
  month: string; // YYYY-MM: pass it as year_ending to start_sales_report
  total: number; // the month's sales when the target was reached
  threshold: number; // the target
  currency: string;
}

export type EventData = OrderCreatedData | ThresholdReachedData;

// What a client receives (the spec's EventOccurrence). `cursor` is set on
// webhook deliveries; a poll carries its cursor in the result instead.
export interface EventOccurrence {
  eventId: string;
  name: EventName;
  timestamp: string;
  data: EventData;
  cursor?: string | null;
}

// --------------------------------------------------------------- catalog ---
// What events/list returns. `delivery` is what we offer: poll (any client,
// no state on our side) and webhook (the server POSTs to the client's URL).
// Push (one long-lived stream per subscriber) is not offered yet: on Workers
// it needs a Durable Object holding every open stream, and no client we
// target uses it (DISCUSSION.md, decision 2).
export const DELIVERY = ["poll", "webhook"] as const;

// No subscription arguments yet: a subscription is "all of this company's
// events of this name". The schema says so, so a client can't think a
// filter it sent was applied.
const NO_ARGUMENTS = { type: "object", properties: {}, additionalProperties: false } as const;

export const EVENT_TYPES = [
  {
    name: "order.created",
    description:
      "A person in your company recorded a new sales order. Carries the order number, date, customer (business name) and total. " +
      "To see it with its lines, call list_orders with customer = the customer and from = to = order_date (it shows the orders table).",
    delivery: [...DELIVERY],
    inputSchema: NO_ARGUMENTS,
    payloadSchema: {
      type: "object",
      properties: {
        order_number: { type: "string", description: "Such as SO-1180." },
        order_date: { type: "string", format: "date" },
        customer: { type: "string", description: "The customer's business name." },
        total: { type: "number" },
        currency: { type: "string", description: "Such as PKR." },
      },
      required: ["order_number", "order_date", "customer", "total", "currency"],
    },
  },
  {
    name: "sales.threshold_reached",
    description:
      "This month's sales reached your company's monthly revenue target (set in the company playbook). Sent once per month. " +
      "A good next step is a report for the year ending that month: start_sales_report with year_ending = month.",
    delivery: [...DELIVERY],
    inputSchema: NO_ARGUMENTS,
    payloadSchema: {
      type: "object",
      properties: {
        month: { type: "string", description: "YYYY-MM." },
        total: { type: "number", description: "The month's sales when the target was reached." },
        threshold: { type: "number", description: "The company's monthly revenue target." },
        currency: { type: "string" },
      },
      required: ["month", "total", "threshold", "currency"],
    },
  },
] as const;

export const isEventName = (name: unknown): name is EventName => typeof name === "string" && (EVENT_NAMES as readonly string[]).includes(name);

// ---------------------------------------------------------------- writing ---
// Writes one event INSIDE the caller's transaction (the outbox). Returns the
// new event's ID, or null when `onceKey` says it already happened (the
// threshold for a month that already reached it).
//
// The lock: one event writer at a time per company until the transaction
// ends. Without it, two orders could take seq 41 and 42, and 42 could commit
// first: a client polling in between would move its cursor past 41 and never
// see it. With it, seq order is commit order within a company, which is
// exactly what "everything after my cursor" needs.
export async function recordEvent(db: TenantTx, name: EventName, data: EventData, onceKey: string | null = null): Promise<string | null> {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('event_stream:' || $1, 0))", [db.orgId]);
  const eventId = `evt_${crypto.randomUUID()}`;
  const rows = await db.query<{ event_id: string }>(
    `INSERT INTO events (org_id, event_id, name, data, once_key) VALUES ($1, $2, $3, $4::jsonb, $5)
     ON CONFLICT (org_id, once_key) DO NOTHING RETURNING event_id`,
    [db.orgId, eventId, name, JSON.stringify(data), onceKey],
  );
  return rows[0]?.event_id ?? null;
}

// The events one new order causes, written in the order's own transaction.
// Returns the IDs to hand to the delivery queue after the commit.
export async function recordOrderEvents(db: TenantTx, order: { order_number: string; order_date: string; customer: string; total: number }): Promise<string[]> {
  const [settings] = await db.query<{ currency: string }>("SELECT currency FROM company_settings WHERE org_id = $1", [db.orgId]);
  const currency = settings?.currency ?? "PKR";
  const ids: string[] = [];
  const created = await recordEvent(db, "order.created", { order_number: order.order_number, order_date: order.order_date, customer: order.customer, total: order.total, currency });
  if (created) ids.push(created);

  // The threshold: the company's own number (decision 4). No target, no event.
  const [target] = await db.query<{ t: number | null }>("SELECT monthly_revenue_target::float8 AS t FROM company_playbook WHERE org_id = $1", [db.orgId]);
  if (target?.t) {
    const month = order.order_date.slice(0, 7);
    const [sum] = await db.query<{ total: number }>(
      `SELECT coalesce(sum(i.quantity * i.unit_price), 0)::float8 AS total
         FROM orders o JOIN order_items i USING (org_id, order_id)
        WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $2::date + interval '1 month'`,
      [db.orgId, `${month}-01`],
    );
    const total = Math.round(sum!.total * 100) / 100;
    if (total >= target.t) {
      // once_key: two orders crossing the target at the same moment still
      // make ONE event; the second insert finds the key taken and does nothing.
      const reached = await recordEvent(db, "sales.threshold_reached", { month, total, threshold: target.t, currency }, `threshold:${month}`);
      if (reached) ids.push(reached);
    }
  }
  return ids;
}

// ---------------------------------------------------------------- cursors ---
// A cursor is a bookmark: "I have seen everything up to here". Ours is the
// company's event sequence number, wrapped so clients treat it as opaque
// (spec: cursors are opaque strings). It names no company: the company
// always comes from the caller's token, so another company's cursor read
// here only ever means a position in the caller's own stream.
const CURSOR = /^c1\.(\d{1,18})$/;
export const toCursor = (seq: number | string) => `c1.${seq}`;
export function fromCursor(cursor: string): number | null {
  const m = CURSOR.exec(cursor);
  return m ? Number(m[1]) : null;
}

// Where "now" is in this company's stream: the newest event's seq, or 0.
export async function headSeq(db: TenantTx): Promise<number> {
  const [row] = await db.query<{ seq: string | null }>("SELECT max(seq)::text AS seq FROM events WHERE org_id = $1", [db.orgId]);
  return Number(row?.seq ?? 0);
}

interface EventRow {
  seq: string;
  event_id: string;
  name: EventName;
  occurred_at: string;
  data: EventData;
}

export const toOccurrence = (r: EventRow, withCursor = false): EventOccurrence => ({
  eventId: r.event_id,
  name: r.name,
  timestamp: new Date(r.occurred_at).toISOString(),
  data: r.data,
  ...(withCursor ? { cursor: toCursor(r.seq) } : {}),
});

// ------------------------------------------------------------------- poll ---
// events/poll: "anything of this name after my cursor?". The server keeps
// nothing per client; the client keeps the cursor (spec: poll needs no
// server-side subscription state). That is why it fits a stateless Worker.
export const POLL_INTERVAL_MS = 30_000;
export const POLL_MAX_EVENTS = 50;

export interface PollResult {
  events: EventOccurrence[];
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
}

export async function pollEvents(
  tenant: TenantRoute,
  input: { name: EventName; cursor: string | null; maxAgeMs?: number; maxEvents?: number },
): Promise<PollResult> {
  const limit = Math.min(Math.max(input.maxEvents ?? POLL_MAX_EVENTS, 1), POLL_MAX_EVENTS);
  return forTenant(tenant, "read", async (db) => {
    // No cursor: "start from now". No events, a fresh bookmark (spec).
    if (input.cursor === null) {
      return { events: [], cursor: toCursor(await headSeq(db)), truncated: false, hasMore: false, nextPollMs: POLL_INTERVAL_MS };
    }
    const after = fromCursor(input.cursor);
    // Where the stream ends RIGHT NOW, read once, before anything else.
    // Codex review: reading the events and then "the head" as two separate
    // statements let an event commit in between, and an empty poll would
    // move the bookmark past it without ever returning it. Everything below
    // reads only up to this captured head; an event that commits later has
    // a higher seq (the per-company lock) and is found by the next poll.
    const head = await headSeq(db);
    // A cursor we never issued: reset to now and say events may have been
    // skipped (spec: report a gap with truncated, never an error).
    if (after === null || after > head) {
      return { events: [], cursor: toCursor(head), truncated: true, hasMore: false, nextPollMs: POLL_INTERVAL_MS };
    }
    const rows = await db.query<EventRow & { too_old: boolean }>(
      `SELECT seq::text AS seq, event_id, name, occurred_at, data,
              ($5::bigint IS NOT NULL AND occurred_at < now() - $5::bigint * interval '1 millisecond') AS too_old
         FROM events
        WHERE org_id = $1 AND name = $2 AND seq > $3 AND seq <= $4
        ORDER BY seq LIMIT $6`,
      [db.orgId, input.name, after, head, input.maxAgeMs ?? null, limit + 1],
    );
    // maxAgeMs: events older than the client wants are skipped, and the
    // client is told so (truncated), never silently (Codex review).
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const truncated = page.some((r) => r.too_old);
    const returned = page.filter((r) => !r.too_old);
    // Move the bookmark past what we looked at. With nothing left, it can
    // jump to the captured head: nothing of this name lies before it.
    const cursor = hasMore ? toCursor(page[page.length - 1]!.seq) : toCursor(head);
    return {
      events: returned.map(({ too_old: _old, ...r }) => toOccurrence(r)),
      cursor,
      truncated,
      hasMore,
      nextPollMs: hasMore ? 0 : POLL_INTERVAL_MS,
    };
  });
}

// ------------------------------------------------- the fallback, for tools ---
// list_recent_events: the same events for clients without the extension
// (today: every Claude surface). Newest first.
export const RECENT_MAX = 20;

export async function recentEvents(tenant: TenantRoute, input: { name?: EventName; limit: number; sinceHours: number }): Promise<EventOccurrence[]> {
  return forTenant(tenant, "read", async (db) => {
    const rows = await db.query<EventRow>(
      `SELECT seq::text AS seq, event_id, name, occurred_at, data FROM events
        WHERE org_id = $1 AND ($2::text IS NULL OR name = $2) AND occurred_at >= now() - $3::int * interval '1 hour'
        ORDER BY seq DESC LIMIT $4`,
      [db.orgId, input.name ?? null, input.sinceHours, Math.min(input.limit, RECENT_MAX)],
    );
    return rows.map((r) => toOccurrence(r));
  });
}

// ------------------------------------------- from an event to an action ---
// Prompt 5: an event is only useful if it leads somewhere. Each event
// suggests ONE next call, as a tool name and exact arguments the model can
// use as they are:
//
//   order.created           -> list_orders for that customer and day
//                              (the OrdersTable widget shows the order)
//   sales.threshold_reached -> start_sales_report for the year ending that
//                              month (a Workflow, a task in clients that
//                              speak Tasks, the TaskStatus widget, and an
//                              admin's approval before anything is published)
//
// The suggestion is written by OUR code from the payload's own fields, never
// copied from text a person typed (book lesson 17.7), and it is only a
// suggestion: the tool it names checks the caller's rights again when it is
// called. An event authorizes nothing.
export interface NextAction {
  tool: "list_orders" | "start_sales_report";
  arguments: Record<string, string>;
  why: string;
}

export function nextAction(e: Pick<EventOccurrence, "name" | "data">): NextAction {
  if (e.name === "order.created") {
    const d = e.data as OrderCreatedData;
    return { tool: "list_orders", arguments: { customer: d.customer, from: d.order_date, to: d.order_date }, why: `See ${d.order_number} with its lines in the orders table.` };
  }
  const d = e.data as ThresholdReachedData;
  return {
    tool: "start_sales_report",
    arguments: { year_ending: d.month },
    why: `${d.month} reached the monthly target: build the sales report for the year ending ${d.month} (an admin approves it before it is published).`,
  };
}

export function describeEvent(e: EventOccurrence): string {
  if (e.name === "order.created") {
    const d = e.data as OrderCreatedData;
    return `${e.timestamp} order.created: ${d.order_number} for ${d.customer} on ${d.order_date}, ${d.total} ${d.currency}`;
  }
  const d = e.data as ThresholdReachedData;
  return `${e.timestamp} sales.threshold_reached: ${d.month} sales reached ${d.total} ${d.currency} (target ${d.threshold})`;
}
