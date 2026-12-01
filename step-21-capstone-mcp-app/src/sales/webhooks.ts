// Step 15: webhook delivery for events (the "we post you a sealed letter"
// mode of the Events extension).
//
// A client calls events/subscribe with an https URL and a secret it made
// (whsec_...). From then on, every matching event in the caller's company is
// POSTed there, signed with that secret, until the subscription expires
// (the client renews it before `refreshBefore`) or the subscriber leaves the
// company.
//
// Three things make this safe to run on a server that many companies share:
// 1. The URL is checked (https, a public host name, no credentials), and the
//    POST never follows redirects, so a subscriber can't point our Worker at
//    an internal address (SSRF).
// 2. The client proves it owns the URL before anything is sent (the
//    verification handshake: we POST a one-time challenge, it echoes it).
// 3. Every delivery is signed (Standard Webhooks: HMAC-SHA256 over
//    "<webhook-id>.<timestamp>.<body>"), so the receiver can tell our letters
//    from forgeries, and the webhook-id stays the same on every retry, so it
//    can ignore copies.
//
// Delivery runs from a queue (stockroom-inventory-events), never inside a tool:
// create_order only drops one message on the queue after its transaction
// commits. The consumer fans that out into one message per subscriber, so a
// receiver that is down is retried on its own and never delays the others.
import { env } from "cloudflare:workers";
import { forTenant, describeDbError, type TenantRoute, type TenantTx } from "../platform/db";
import { fromCursor, headSeq, toCursor, toOccurrence, type EventName } from "./events";
import { currentTenant, logEvent, tenantRoute, type TenantContext, type TenantEnvelope } from "../platform/tenant";
import { span } from "../platform/spans";

export const EVENTS_QUEUE = "stockroom-inventory-events";

// ------------------------------------------------------------- the queue ---
// Every message carries the tenant envelope (AGENTS.md: background work).
export type EventMessage =
  // Step 1, sent by the tool after its commit: "these events were written".
  | { kind: "fanout"; tenant: TenantEnvelope; eventIds: string[] }
  // Step 2, sent by the fan-out: "deliver this event to this subscription".
  | { kind: "deliver"; tenant: TenantEnvelope; eventId: string; subscriptionId: string };

// Hands the new events to the queue. Called AFTER the order's transaction
// committed. If the queue can't be reached, the order and its events are
// still saved (poll and list_recent_events see them); only the webhook
// letters for them are missed, and the log says so.
export async function publishEvents(tenant: TenantContext, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  try {
    // Step 17: a span, so the tool call's trace shows the hand-off to the queue.
    await span("queue send", { "messaging.system": "cloudflare_queues", "messaging.destination.name": EVENTS_QUEUE, "messaging.batch.message_count": 1 }, () =>
      (env.EVENTS as Queue<EventMessage>).send({ kind: "fanout", tenant: { orgId: tenant.orgId, userId: tenant.userId, requestId: tenant.requestId }, eventIds }),
    );
  } catch (error) {
    logEvent(tenant, "events_publish_failed", { events: eventIds.length, kind: error instanceof Error ? error.name : "unknown" });
  }
}

// --------------------------------------------------------- subscriptions ---
export const TTL_DEFAULT_MS = 24 * 60 * 60 * 1000; // one day
export const TTL_MIN_MS = 5 * 60 * 1000; // five minutes
export const TTL_MAX_MS = 7 * 24 * 60 * 60 * 1000; // a week; we don't grant "never expires"
export const MAX_SUBSCRIPTIONS_PER_USER = 10;

// The spec's error codes for events/* (Error Handling table).
export const EVENT_ERRORS = {
  InvalidParams: -32602,
  NotFound: -32023,
  Forbidden: -32024,
  ResourceExhausted: -32025,
  Unsupported: -32026,
  CallbackEndpointError: -32027,
} as const;

export class EventsError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export type DeliveryError = "connection_refused" | "timeout" | "tls_error" | "http_4xx" | "http_5xx" | "challenge_failed";

export interface SubscribeInput {
  name: EventName;
  url: string;
  secret: string;
  ttlMs?: number | null;
  // A cursor the client wants replay from. We don't replay webhooks, so a
  // cursor behind "now" is answered with truncated: true (spec: say there
  // is a gap, don't hide it). Catch up with events/poll instead.
  cursor?: string | null;
}

export interface SubscribeResult {
  resultType: "complete";
  id: string;
  refreshBefore: string;
  cursor: string;
  truncated: boolean;
  deliveryStatus: { active: boolean; lastDeliveryAt: string | null; lastError: DeliveryError | null; failedSince: string | null };
}

interface SubscriptionRow {
  subscription_id: string;
  user_id: string;
  event_name: EventName;
  url: string;
  secret_sealed: string;
  refresh_before: string;
  last_delivery_at: string | null;
  last_error: DeliveryError | null;
  failed_since: string | null;
}

// A URL we are willing to POST to. https only (spec), a real public host
// name: no IP addresses, no localhost or internal names, no user:password,
// default port. Cloudflare already refuses most private addresses from a
// Worker; this is the second fence, and it gives the client a clear reason.
export function checkWebhookUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "delivery.url is not a valid URL.";
  }
  if (url.protocol !== "https:") return "delivery.url must use https.";
  if (url.username || url.password) return "delivery.url must not contain a user name or password.";
  if (url.port && url.port !== "443") return "delivery.url must use the default https port.";
  // A trailing dot ("localhost.") is the same name; strip it before the
  // checks below, or it would slip past them (Codex review).
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (/^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) return "delivery.url must use a host name, not an IP address.";
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|intranet|lan|home|corp)$/.test(host)) return "delivery.url must be a public host name.";
  if (raw.length > 500) return "delivery.url is too long (500 characters at most).";
  return null;
}

// whsec_ + base64 of 24 to 64 random bytes (spec).
export function secretBytes(secret: string): Uint8Array | null {
  const m = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret);
  if (!m) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
}

const b64 = (bytes: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// ---------------------------------------------------- sealing the secret ---
// The client's secret has to be stored (we sign every later delivery with
// it), but a copy of the database alone must not be enough to forge
// letters to the client. So it is encrypted (AES-GCM) with a key derived
// (HKDF, with a label of its own) from WEBHOOK_SEAL_KEY.
// Step 16: its own Wrangler secret, used for nothing else (one secret, one
// job). Until step 15 it was derived from BETTER_AUTH_SECRET, so rotating
// the auth secret would have silently broken every webhook. Rotating this
// key means re-sealing the stored client secrets first (SECURITY.md).
async function sealingKey(): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.WEBHOOK_SEAL_KEY), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("stockroom-mcp"), info: new TextEncoder().encode("webhook secrets v1") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealSecret(secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealingKey(), new TextEncoder().encode(secret));
  return `v1.${b64(iv)}.${b64(sealed)}`;
}

export async function unsealSecret(sealed: string): Promise<string> {
  const [version, iv, data] = sealed.split(".");
  if (version !== "v1" || !iv || !data) throw new Error("unknown sealed secret format");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await sealingKey(), unb64(data));
  return new TextDecoder().decode(plain);
}

// --------------------------------------------------------------- signing ---
// Standard Webhooks, as the spec requires: base64 HMAC-SHA256 with the
// secret's bytes over "<webhook-id>.<webhook-timestamp>.<raw body>".
export async function signature(secret: string, webhookId: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", secretBytes(secret)!, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${webhookId}.${timestamp}.${body}`));
  return `v1,${b64(mac)}`;
}

// One signed POST. Never follows a redirect (a redirect could lead to an
// internal address), gives up after 10 seconds.
async function post(url: string, secret: string, subscriptionId: string, webhookId: string, body: string): Promise<{ ok: true; text: string } | { ok: false; error: DeliveryError; status?: number }> {
  const timestamp = Math.floor(Date.now() / 1000);
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
      headers: {
        "content-type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signature(secret, webhookId, timestamp, body),
        "X-MCP-Subscription-Id": subscriptionId,
      },
      body,
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timeout" : /tls|ssl|certificate/i.test(String(error)) ? "tls_error" : "connection_refused" };
  }
  const text = await response.text().catch(() => "");
  if (response.status >= 200 && response.status < 300) return { ok: true, text };
  return { ok: false, error: response.status >= 500 ? "http_5xx" : "http_4xx", status: response.status };
}

// The handshake: "prove this URL is yours". We POST a one-time challenge,
// signed like any letter; the receiver answers 2xx with {"challenge": ...}.
async function verifyEndpoint(url: string, secret: string, subscriptionId: string): Promise<DeliveryError | null> {
  const challenge = b64(crypto.getRandomValues(new Uint8Array(24)));
  const reply = await post(url, secret, subscriptionId, `msg_verify_${crypto.randomUUID()}`, JSON.stringify({ type: "verification", challenge }));
  if (!reply.ok) return reply.error;
  let echoed: unknown;
  try {
    echoed = (JSON.parse(reply.text) as { challenge?: unknown }).challenge;
  } catch {
    return "challenge_failed";
  }
  return typeof echoed === "string" && (await sameText(echoed, challenge)) ? null : "challenge_failed";
}

// Compares two strings without leaking, through timing, how much matched.
async function sameText(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
  const xa = new Uint8Array(x!);
  const ya = new Uint8Array(y!);
  let diff = 0;
  for (let i = 0; i < xa.length; i++) diff |= xa[i]! ^ ya[i]!;
  return diff === 0;
}

// Failing for longer than the queue keeps retrying (about 10 minutes) means
// letters have been given up on: say so instead of "active" (Codex review).
const GAVE_UP_AFTER_MS = 15 * 60 * 1000;

const statusOf = (r: Pick<SubscriptionRow, "last_delivery_at" | "last_error" | "failed_since">) => ({
  active: !r.failed_since || Date.now() - new Date(r.failed_since).getTime() < GAVE_UP_AFTER_MS,
  lastDeliveryAt: r.last_delivery_at ? new Date(r.last_delivery_at).toISOString() : null,
  lastError: r.last_error,
  failedSince: r.failed_since ? new Date(r.failed_since).toISOString() : null,
});

// events/subscribe. The subscription key is (person, URL, event): a repeat
// call refreshes the same subscription (spec: idempotent), with a new TTL
// and the new secret if the client rotated it.
export async function subscribe(tenant: TenantContext, input: SubscribeInput): Promise<SubscribeResult> {
  const urlProblem = checkWebhookUrl(input.url);
  if (urlProblem) throw new EventsError(EVENT_ERRORS.InvalidParams, urlProblem);
  if (!secretBytes(input.secret)) throw new EventsError(EVENT_ERRORS.InvalidParams, "delivery.secret must be whsec_ followed by base64 of 24 to 64 random bytes.");
  // "null" (never expire) and anything out of range are clamped: the
  // server's refreshBefore is the one that counts (spec).
  const ttl = Math.min(Math.max(input.ttlMs ?? TTL_DEFAULT_MS, TTL_MIN_MS), TTL_MAX_MS);
  const refreshBefore = new Date(Date.now() + ttl).toISOString();

  const existing = await forTenant(tenant, "read", (db) =>
    db.query<SubscriptionRow>(
      `SELECT subscription_id, user_id, event_name, url, secret_sealed, refresh_before, last_delivery_at, last_error, failed_since
         FROM event_subscriptions WHERE org_id = $1 AND user_id = $2`,
      [tenant.orgId, tenant.userId],
    ),
  );
  const same = existing.find((s) => s.url === input.url && s.event_name === input.name);
  if (!same && existing.length >= MAX_SUBSCRIPTIONS_PER_USER) {
    throw new EventsError(EVENT_ERRORS.ResourceExhausted, `You already have ${MAX_SUBSCRIPTIONS_PER_USER} webhook subscriptions; remove one with events/unsubscribe first.`, {
      limit: "subscriptions",
      max: MAX_SUBSCRIPTIONS_PER_USER,
    });
  }
  const subscriptionId = same?.subscription_id ?? `sub_${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;

  // Verify the URL once per (person, URL), and again whenever the secret
  // changes on a refresh (a new secret must prove itself too).
  const knownUrl = existing.find((s) => s.url === input.url);
  const sameSecret = knownUrl ? (await unsealSecret(knownUrl.secret_sealed).catch(() => null)) === input.secret : false;
  if (!sameSecret) {
    const failure = await verifyEndpoint(input.url, input.secret, subscriptionId);
    if (failure) {
      logEvent(tenant, "webhook_verification_failed", { event: input.name, reason: failure });
      throw new EventsError(EVENT_ERRORS.CallbackEndpointError, "The webhook URL did not pass verification: it must answer our signed POST with 2xx and the same challenge.", { reason: failure });
    }
  }

  const sealed = await sealSecret(input.secret);
  const [row, head] = await forTenant(tenant, "write", async (db) => {
    const rows = await db.query<SubscriptionRow>(
      `INSERT INTO event_subscriptions (org_id, subscription_id, user_id, event_name, url, secret_sealed, refresh_before)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (org_id, user_id, url, event_name)
       DO UPDATE SET secret_sealed = EXCLUDED.secret_sealed, refresh_before = EXCLUDED.refresh_before
       RETURNING subscription_id, user_id, event_name, url, secret_sealed, refresh_before, last_delivery_at, last_error, failed_since`,
      [tenant.orgId, subscriptionId, tenant.userId, input.name, input.url, sealed, refreshBefore],
    );
    return [rows[0]!, await headSeq(db)] as const;
  });
  logEvent(tenant, same ? "webhook_subscription_refreshed" : "webhook_subscribed", { event: input.name, subscriptionId: row.subscription_id });
  const asked = input.cursor ? fromCursor(input.cursor) : null;
  const truncated = input.cursor != null && (asked === null || asked < head);
  return { resultType: "complete", id: row.subscription_id, refreshBefore, cursor: toCursor(head), truncated, deliveryStatus: statusOf(row) };
}

// events/unsubscribe: (person, URL, event). Only your own subscriptions;
// someone else's looks exactly like one that doesn't exist.
export async function unsubscribe(tenant: TenantContext, input: { name: EventName; url: string }): Promise<void> {
  const removed = await forTenant(tenant, "write", (db) =>
    db.query("DELETE FROM event_subscriptions WHERE org_id = $1 AND user_id = $2 AND url = $3 AND event_name = $4 RETURNING 1", [
      tenant.orgId,
      tenant.userId,
      input.url,
      input.name,
    ]),
  );
  if (removed.length === 0) throw new EventsError(EVENT_ERRORS.NotFound, "No such subscription.", { kind: "subscription" });
  logEvent(tenant, "webhook_unsubscribed", { event: input.name });
}

// -------------------------------------------------------------- delivery ---
// Fan-out: "who in THIS company wants these events?". Row-level security
// keeps the query inside the company named in the envelope; a subscriber
// whose subscription expired is skipped (they must renew).
export async function fanOut(body: Extract<EventMessage, { kind: "fanout" }>, send: (messages: EventMessage[]) => Promise<void>): Promise<number> {
  const route = await tenantRoute(body.tenant.orgId);
  if (!route) return 0;
  const targets = await forTenant(route, "read", (db) =>
    db.query<{ event_id: string; subscription_id: string }>(
      `SELECT e.event_id, s.subscription_id FROM events e
         JOIN event_subscriptions s ON s.org_id = e.org_id AND s.event_name = e.name
        WHERE e.org_id = $1 AND e.event_id = ANY($2::text[]) AND s.refresh_before > now()`,
      [route.orgId, body.eventIds],
    ),
  );
  if (targets.length) await send(targets.map((t) => ({ kind: "deliver", tenant: body.tenant, eventId: t.event_id, subscriptionId: t.subscription_id })));
  return targets.length;
}

export const webhookIdFor = (subscriptionId: string, eventId: string) => `msg_${subscriptionId.slice(4)}_${eventId.slice(4)}`;

export type DeliveryOutcome = "delivered" | "skipped" | "subscriber_gone" | "gone" | "retry";

// One letter to one subscriber. Returns what happened; "retry" asks the
// queue to try again later (with the same webhook-id).
export async function deliver(body: Extract<EventMessage, { kind: "deliver" }>): Promise<DeliveryOutcome> {
  const route = await tenantRoute(body.tenant.orgId);
  if (!route) return "skipped";
  const found = await forTenant(route, "read", async (db) => {
    const [sub] = await db.query<SubscriptionRow>(
      `SELECT subscription_id, user_id, event_name, url, secret_sealed, refresh_before, last_delivery_at, last_error, failed_since
         FROM event_subscriptions WHERE org_id = $1 AND subscription_id = $2 AND refresh_before > now()`,
      [db.orgId, body.subscriptionId],
    );
    const [event] = await db.query<{ seq: string; event_id: string; name: EventName; occurred_at: string; data: never }>(
      "SELECT seq::text AS seq, event_id, name, occurred_at, data FROM events WHERE org_id = $1 AND event_id = $2",
      [db.orgId, body.eventId],
    );
    return { sub, event };
  });
  // Unsubscribed or expired since the fan-out: nothing to send.
  if (!found.sub || !found.event || found.sub.event_name !== found.event.name) return "skipped";
  const sub = found.sub;

  // Authority at delivery time (spec, and AGENTS.md): the subscriber may
  // have left the company since they subscribed. Then the subscription is
  // removed and nothing is sent.
  const member = await currentTenant(route.orgId, sub.user_id, body.tenant.requestId);
  if (!member.ok) {
    await removeSubscription(route, sub.subscription_id);
    logEvent({ ...body.tenant, userId: sub.user_id }, "webhook_subscriber_gone", { subscriptionId: sub.subscription_id });
    return "subscriber_gone";
  }

  // No cursor in the letter: we don't replay webhooks from a cursor, and a
  // per-event cursor would be unsafe to store (event 42 can arrive while
  // 41 is still being retried). Clients that need catch-up use events/poll.
  const occurrence = { ...toOccurrence(found.event), cursor: null };
  // The letter's ID is per (subscription, event), stable across retries:
  // the same event sent to two subscriptions is two letters (spec), and a
  // retry of one letter keeps its ID so the receiver can drop the copy.
  const reply = await post(sub.url, await unsealSecret(sub.secret_sealed), sub.subscription_id, webhookIdFor(sub.subscription_id, occurrence.eventId), JSON.stringify(occurrence));
  await forTenant(route, "write", (db) => recordDelivery(db, sub.subscription_id, reply.ok ? null : reply.error, Number(found.event!.seq)));
  if (reply.ok) return "delivered";
  // 410 Gone: the receiver says "stop" (spec: not retried). We drop the
  // subscription. Any other failure is retried by the queue.
  if (reply.status === 410) {
    await removeSubscription(route, sub.subscription_id);
    return "gone";
  }
  // 413 is not retried either: the same body would be too large again.
  if (reply.status === 413) return "skipped";
  return "retry";
}

// What the client sees as deliveryStatus when it next refreshes.
async function recordDelivery(db: TenantTx, subscriptionId: string, error: DeliveryError | null, seq: number): Promise<void> {
  if (error) {
    await db.query("UPDATE event_subscriptions SET last_error = $3, failed_since = coalesce(failed_since, now()) WHERE org_id = $1 AND subscription_id = $2", [
      db.orgId,
      subscriptionId,
      error,
    ]);
  } else {
    await db.query(
      `UPDATE event_subscriptions SET last_error = NULL, failed_since = NULL, last_delivery_at = now(), last_seq = greatest(coalesce(last_seq, 0), $3)
        WHERE org_id = $1 AND subscription_id = $2`,
      [db.orgId, subscriptionId, seq],
    );
  }
}

async function removeSubscription(route: TenantRoute, subscriptionId: string): Promise<void> {
  await forTenant(route, "write", (db) => db.query("DELETE FROM event_subscriptions WHERE org_id = $1 AND subscription_id = $2", [db.orgId, subscriptionId]));
}

// The queue() entry point for the events queue and its dead-letter queue.
// Each message is acked or retried on its own.
export const RETRY_BASE_SECONDS = 60;

export async function consumeEvents(batch: MessageBatch<EventMessage>): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  const send = async (messages: EventMessage[]) => {
    // sendBatch takes at most 100 messages at a time.
    for (let i = 0; i < messages.length; i += 100) {
      const chunk = messages.slice(i, i + 100);
      await span("queue send", { "messaging.system": "cloudflare_queues", "messaging.destination.name": EVENTS_QUEUE, "messaging.batch.message_count": chunk.length }, () =>
        (env.EVENTS as Queue<EventMessage>).sendBatch(chunk.map((body) => ({ body }))),
      );
    }
  };
  for (const message of batch.messages) {
    const body = message.body;
    if (deadLetters) {
      // Gave up after every retry: the subscription row already says
      // last_error and failed_since, which is what a client sees in
      // deliveryStatus when it refreshes. Log it and let it go.
      logEvent(body.tenant, "event_delivery_gave_up", { kind: body.kind });
      message.ack();
      continue;
    }
    try {
      if (body.kind === "fanout") {
        const n = await fanOut(body, send);
        logEvent(body.tenant, "events_fanned_out", { events: body.eventIds.length, deliveries: n });
        message.ack();
      } else {
        const outcome = await deliver(body);
        logEvent(body.tenant, "event_delivery", { outcome, eventId: body.eventId, subscriptionId: body.subscriptionId, attempt: message.attempts });
        if (outcome === "retry") message.retry({ delaySeconds: RETRY_BASE_SECONDS * message.attempts });
        else message.ack();
      }
    } catch (error) {
      console.error(JSON.stringify({ event: "event_message_retry", queue: batch.queue, kind: body.kind, attempts: message.attempts, ...describeDbError(error) }));
      message.retry({ delaySeconds: RETRY_BASE_SECONDS * message.attempts });
    }
  }
}

