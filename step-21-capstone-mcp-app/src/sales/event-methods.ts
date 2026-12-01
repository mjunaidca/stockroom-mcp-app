// Step 15: the Events extension's methods, for THIS caller.
//
//   events/list         the two event types we offer, with their payload shapes
//   events/poll         "anything after my cursor?" (no state on our side)
//   events/subscribe    webhook: "post my company's events to this URL"
//   events/unsubscribe  stop that
//   events/stream       push: not offered yet, answered with Unsupported
//
// Built per request like every tool, closed over the verified tenant: the
// company always comes from the token, never from params. SDK 2.4.0 has no
// Events helper; events/* are extension methods the SDK lets us register
// with our own params schema (like tasks/* in step 14).
import { ProtocolError, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { EVENT_TYPES, EVENTS_EXTENSION, isEventName, pollEvents, POLL_MAX_EVENTS, type EventName } from "./events";
import { logEvent, type TenantContext } from "../platform/tenant";
import { EVENT_ERRORS, EventsError, subscribe, unsubscribe } from "./webhooks";

interface EventsCtx {
  mcpReq: { envelope?: object };
}

// Which extensions the client declared on this request (names only), so the
// live log shows whether a client really speaks Events (step 14 lesson:
// believe the traffic, not the support table).
export function declaredExtensions(envelope: object | undefined): string[] {
  const caps = (envelope as Record<string, { extensions?: Record<string, unknown> }> | undefined)?.["io.modelcontextprotocol/clientCapabilities"];
  return Object.keys(caps?.extensions ?? {});
}

// Every subscription method takes `arguments`. We offer no filters yet, so
// anything other than an empty object is refused rather than silently
// ignored (the client would think its filter was applied).
const noArguments = z.object({}).strict().optional();

const name = z.string().max(100);

// The spec's errors, as JSON-RPC errors.
const unknownEvent = (n: string) => new ProtocolError(EVENT_ERRORS.NotFound, `No event named ${JSON.stringify(n).slice(0, 110)}. Call events/list for the events this server offers.`, { kind: "event" });

function checkName(n: string): EventName {
  if (!isEventName(n)) throw unknownEvent(n);
  return n;
}

function asProtocolError(error: unknown): never {
  if (error instanceof EventsError) throw new ProtocolError(error.code, error.message, error.data);
  if (error instanceof ProtocolError) throw error;
  throw new ProtocolError(-32603, "The events store could not be reached just now. Try again in a moment.");
}

export function registerEvents(server: McpServer, tenant: TenantContext): void {
  // listChanged false: our list of event types is fixed per release.
  server.server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} } });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- extension methods are not in the SDK's typed method map
  const setHandler = server.server.setRequestHandler.bind(server.server) as any;
  const log = (method: string, ctx: EventsCtx, fields: Record<string, unknown> = {}) =>
    logEvent(tenant, "events_call", { method, clientExtensions: declaredExtensions(ctx.mcpReq.envelope), ...fields });

  setHandler("events/list", { params: z.object({ cursor: z.string().max(200).optional() }).passthrough() }, async (_p: unknown, ctx: EventsCtx) => {
    log("events/list", ctx);
    return { resultType: "complete", events: EVENT_TYPES };
  });

  setHandler(
    "events/poll",
    {
      params: z
        .object({
          name,
          arguments: noArguments,
          cursor: z.string().max(200).nullable().optional(),
          maxAgeMs: z.number().int().min(0).max(30 * 24 * 60 * 60 * 1000).optional(),
          maxEvents: z.number().int().min(1).max(1000).optional(),
        })
        .passthrough(),
    },
    async (p: { name: string; cursor?: string | null; maxAgeMs?: number; maxEvents?: number }, ctx: EventsCtx) => {
      const eventName = checkName(p.name);
      log("events/poll", ctx, { name: eventName, fromNow: p.cursor == null });
      try {
        const result = await pollEvents(tenant, { name: eventName, cursor: p.cursor ?? null, maxAgeMs: p.maxAgeMs, maxEvents: Math.min(p.maxEvents ?? POLL_MAX_EVENTS, POLL_MAX_EVENTS) });
        return { resultType: "complete", ...result };
      } catch (error) {
        logEvent(tenant, "events_poll_failed", { kind: error instanceof Error ? error.name : "unknown" });
        asProtocolError(error);
      }
    },
  );

  setHandler(
    "events/subscribe",
    {
      params: z
        .object({
          name,
          arguments: noArguments,
          delivery: z.object({ mode: z.string().max(20), url: z.string().max(2000).optional(), secret: z.string().max(200).optional() }).passthrough(),
          cursor: z.string().max(200).nullable().optional(),
          // Step 16: bounded like events/poll's (30 days); no unbounded numbers.
          maxAgeMs: z.number().int().min(0).max(30 * 24 * 60 * 60 * 1000).optional(),
          ttlMs: z.number().int().min(0).max(30 * 24 * 60 * 60 * 1000).nullable().optional(),
        })
        .passthrough(),
    },
    async (p: { name: string; delivery: { mode: string; url?: string; secret?: string }; ttlMs?: number | null; cursor?: string | null }, ctx: EventsCtx) => {
      const eventName = checkName(p.name);
      log("events/subscribe", ctx, { name: eventName, mode: p.delivery.mode });
      if (p.delivery.mode !== "webhook") {
        throw new ProtocolError(EVENT_ERRORS.Unsupported, `events/subscribe is for webhook delivery; use events/poll for polling. Push is not offered by this server.`, {
          feature: "deliveryMode",
          value: p.delivery.mode,
        });
      }
      if (!p.delivery.url || !p.delivery.secret) throw new ProtocolError(EVENT_ERRORS.InvalidParams, "delivery.url and delivery.secret are required for webhook delivery.");
      try {
        return await subscribe(tenant, { name: eventName, url: p.delivery.url, secret: p.delivery.secret, ttlMs: p.ttlMs, cursor: p.cursor });
      } catch (error) {
        asProtocolError(error);
      }
    },
  );

  setHandler(
    "events/unsubscribe",
    { params: z.object({ name, arguments: noArguments, delivery: z.object({ url: z.string().max(2000) }).passthrough() }).passthrough() },
    async (p: { name: string; delivery: { url: string } }, ctx: EventsCtx) => {
      const eventName = checkName(p.name);
      log("events/unsubscribe", ctx, { name: eventName });
      try {
        await unsubscribe(tenant, { name: eventName, url: p.delivery.url });
        return { resultType: "complete" };
      } catch (error) {
        asProtocolError(error);
      }
    },
  );

  // Push is a real mode of the spec, so a client asking for it gets the
  // spec's "Unsupported" with the reason, not "method not found".
  setHandler("events/stream", { params: z.object({ name }).passthrough() }, async (p: { name: string }, ctx: EventsCtx) => {
    checkName(p.name);
    log("events/stream", ctx, { name: p.name });
    throw new ProtocolError(EVENT_ERRORS.Unsupported, "Push delivery (events/stream) is not offered by this server yet. Use events/poll, or events/subscribe with a webhook.", {
      feature: "deliveryMode",
      value: "push",
    });
  });
}

