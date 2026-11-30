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
import { tenantObjectName, type TenantContext } from "./tenant";

export class UserState extends DurableObject<Env> {
  // Filled in by prompts 4 to 6 (draft, write limit, clean-up alarm).
}

// The only way the server reaches a UserState: from the tenant context that
// was resolved from the verified token (src/tenant.ts). It takes the whole
// context, not two strings, so a tool can't hand it an ID from its input by
// mistake: there is no orgId or userId parameter anywhere to fill in.
//
// getByName creates nothing and wakes nothing: the object starts only when
// a method is first called on the stub.
export function userState(ctx: Pick<TenantContext, "orgId" | "userId">): DurableObjectStub<UserState> {
  return env.USER_STATE.getByName(tenantObjectName(ctx));
}
