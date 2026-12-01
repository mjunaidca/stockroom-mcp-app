// Step 11: per-user state in a Durable Object.
//
// One UserState object per signed-in person in one company, named
// "org:<orgId>:user:<userId>". The same name reaches the same object from
// any copy of the Worker, anywhere, and the object handles one request at a
// time while it reads and writes its storage, so what it stores is exact
// right now (unlike KV, which can be a minute stale).
//
// What lives here: short-lived, per-person working state (the draft order,
// the write limit). What never lives here: business records (Neon is the
// source of truth) or anything another person must see.
//
// The object keeps nothing important in class fields: Cloudflare takes an
// idle object out of memory after a short while, and the next call starts a
// fresh instance that reads its storage back. Storage survives; fields don't.
import { DurableObject, env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "../platform/tenant";
import type { DraftCustomer } from "./orders";

// ------------------------------------------------------------------ draft ---

// An order not recorded yet: one customer and up to 25 lines. Only SKU,
// name and quantity are kept; the price is looked up when the draft is shown
// or submitted (today's list price, exactly as create_order charges).
export interface DraftLine {
  sku: string;
  name: string;
  quantity: number;
}

export interface Draft {
  customer: DraftCustomer | null;
  lines: DraftLine[];
  // Goes up by one on every change. submit_order_draft clears the draft only if
  // the version is still the one it submitted, so a line added while the
  // order was being saved is not thrown away with it.
  version: number;
  updatedAt: number; // ms since 1970, for the clean-up alarm (prompt 6)
}

// The same limits as create_order, so a draft that fits always submits.
export const DRAFT_MAX_LINES = 25;
export const DRAFT_MAX_QUANTITY = 100_000;

// A change the tool has already checked against the company's catalog:
// "add" adds to a line's quantity, "set" replaces it (0 removes the line).
export interface DraftChange {
  customer?: DraftCustomer;
  lines?: (DraftLine & { mode: "add" | "set" })[];
}

export type DraftUpdate = { ok: true; draft: Draft } | { ok: false; message: string };

// The pure rule, kept out of the class so it is easy to read and test.
// `lastVersion` is the highest version this person's draft ever had (review
// fix, step 20): versions never start again at 1 after a clear, so a slow
// submit holding "version 1" can't clear a NEW draft that also reached 1.
export function applyChange(current: Draft | null, change: DraftChange, now: number, lastVersion = 0): DraftUpdate {
  const lines = new Map((current?.lines ?? []).map((l) => [l.sku, { ...l }]));
  for (const line of change.lines ?? []) {
    const before = lines.get(line.sku)?.quantity ?? 0;
    const quantity = line.mode === "add" ? before + line.quantity : line.quantity;
    if (quantity > DRAFT_MAX_QUANTITY) {
      return { ok: false, message: `${line.sku} would reach ${quantity} units; one line can hold at most ${DRAFT_MAX_QUANTITY}. Nothing was changed.` };
    }
    if (quantity <= 0) lines.delete(line.sku);
    else lines.set(line.sku, { sku: line.sku, name: line.name, quantity });
  }
  if (lines.size > DRAFT_MAX_LINES) {
    return { ok: false, message: `A draft holds at most ${DRAFT_MAX_LINES} lines (one order's limit); this change would make ${lines.size}. Nothing was changed. Submit this draft first, then start another.` };
  }
  return {
    ok: true,
    draft: {
      customer: change.customer ?? current?.customer ?? null,
      lines: [...lines.values()],
      version: Math.max(current?.version ?? 0, lastVersion) + 1,
      updatedAt: now,
    },
  };
}

// ------------------------------------------------------------ write limit ---

// A token bucket (Muhammad's pick, DISCUSSION.md): the bucket holds at most
// 10 tokens, one write spends one, and one token comes back every 6 seconds.
// So a burst of 10 goes straight through (an agent firing several calls at
// once), and over ANY 60 seconds at most 10 + 10 = 20 writes pass, which is
// Stockroom's "20 a minute", exactly. The longest wait is 6 seconds.
export const WRITE_BURST = 10;
export const WRITE_REFILL_MS = 6_000;

export interface Bucket {
  tokens: number; // may be fractional: refill is continuous
  at: number; // when tokens was last worked out, ms since 1970
}

export type WriteCheck = { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number };

// The pure rule, kept out of the class so it is easy to read and test.
export function spendToken(bucket: Bucket | null, now: number): { bucket: Bucket; check: WriteCheck } {
  const start = bucket ?? { tokens: WRITE_BURST, at: now };
  // Refill for the time since the last call (never above the burst, and
  // never negative if a clock steps back).
  const tokens = Math.min(WRITE_BURST, start.tokens + Math.max(0, now - start.at) / WRITE_REFILL_MS);
  if (tokens >= 1) return { bucket: { tokens: tokens - 1, at: now }, check: { ok: true, remaining: Math.floor(tokens - 1) } };
  // Not enough: say when the next whole token will be there.
  return { bucket: { tokens, at: now }, check: { ok: false, retryAfterSeconds: Math.ceil(((1 - tokens) * WRITE_REFILL_MS) / 1000) } };
}

// ------------------------------------------------------------- clean-up ---

// A draft left untouched this long is thrown away (prompt 6).
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

// ------------------------------------------------------------ the object ---

const DRAFT = "draft";
const WRITES = "writes";
// The highest draft version handed out (never reset by a clear).
const DRAFT_SEQ = "draft-seq";

export class UserState extends DurableObject<Env> {
  // Methods below are called over RPC (stub.getDraft(), stub.changeDraft(...)).
  // While one of them reads and writes storage, the object takes no other
  // call (Cloudflare's input gates), so a read-change-write here can't be
  // interleaved with a second call for the same person.

  // One write by this person: spends a token or says when to retry. The
  // read and the write below happen with no other call in between (input
  // gates), so two calls arriving together can't both spend the last token,
  // which is exactly the race KV would lose.
  async spendWriteToken(): Promise<WriteCheck> {
    const now = Date.now();
    const { bucket, check } = spendToken((await this.ctx.storage.get<Bucket>(WRITES)) ?? null, now);
    await this.ctx.storage.put(WRITES, bucket);
    // A person who only ever writes (never drafts) still leaves a bucket
    // behind; make sure some alarm will eventually tidy it up.
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return check;
  }

  async getDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>(DRAFT)) ?? null;
  }

  async changeDraft(change: DraftChange): Promise<DraftUpdate> {
    const result = applyChange(await this.getDraft(), change, Date.now(), (await this.ctx.storage.get<number>(DRAFT_SEQ)) ?? 0);
    if (!result.ok) return result;
    await this.ctx.storage.put(DRAFT_SEQ, result.draft.version);
    if (result.draft.lines.length === 0 && !result.draft.customer) await this.ctx.storage.delete(DRAFT);
    else await this.ctx.storage.put(DRAFT, result.draft);
    // Every change pushes the clean-up back to 24 hours from now. An object
    // has ONE alarm, and setAlarm replaces it, so there is never a queue of
    // old timers to cancel.
    await this.ctx.storage.setAlarm(result.draft.updatedAt + DRAFT_TTL_MS);
    return result;
  }

  // Cloudflare calls this when the alarm time comes, even if nobody has
  // called the object for a day: it wakes the object just for this.
  // 1. A draft untouched for 24 hours is thrown away.
  // 2. What is left decides the next alarm: a newer draft keeps its own 24
  //    hours, and a write bucket is kept until it would be full again
  //    (deleting it earlier would hand back spent tokens and break "20 a
  //    minute"). With nothing left, deleteAll() empties the object (and,
  //    with our compatibility date, its alarm). An object with empty
  //    storage stops existing and costs nothing.
  // If alarm() throws, Cloudflare retries it with backoff, so a clean-up is
  // never silently skipped.
  async alarm(): Promise<void> {
    const now = Date.now();
    let draft = await this.getDraft();
    if (draft && now - draft.updatedAt >= DRAFT_TTL_MS) {
      // A day old: no submit can still be in flight, so the version counter
      // goes with it.
      await this.ctx.storage.delete([DRAFT, DRAFT_SEQ]);
      draft = null;
    }
    const bucket = await this.ctx.storage.get<Bucket>(WRITES);
    const next = Math.max(draft ? draft.updatedAt + DRAFT_TTL_MS : 0, bucket ? bucket.at + WRITE_BURST * WRITE_REFILL_MS : 0);
    if (next > now) await this.ctx.storage.setAlarm(next);
    else await this.ctx.storage.deleteAll();
  }

  // Clears the draft. With a version, only if the draft is still that version
  // (submit_order_draft's case); returns whether it was cleared.
  async clearDraft(ifVersion?: number): Promise<{ cleared: boolean; draft: Draft | null }> {
    const draft = await this.getDraft();
    if (!draft) return { cleared: false, draft: null };
    if (ifVersion !== undefined && draft.version !== ifVersion) return { cleared: false, draft };
    await this.ctx.storage.delete(DRAFT);
    return { cleared: true, draft: null };
  }
}

// The only way the server reaches a UserState: from the tenant context that
// was resolved from the verified token (src/platform/tenant.ts). It takes the whole
// context, not two strings, so a tool can't hand it an ID from its input by
// mistake: there is no orgId or userId parameter anywhere to fill in.
//
// getByName creates nothing and wakes nothing: the object starts only when
// a method is first called on the stub.
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return env.USER_STATE.getByName(tenantObjectName(ctx));
}
