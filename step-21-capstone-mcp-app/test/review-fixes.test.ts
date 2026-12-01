// Fixes from the review of steps 01 to 19 (REVIEW-TRACKING.md, section 2).
// Each test names the step whose bug it pins; the fix lives in this step.
import { env, exports } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { joinCompany, newUser, sessionCookie } from "./users";
import { removeMember } from "../src/platform/company";
import { databaseUnavailable } from "../src/platform/server";
import { currentTenant } from "../src/platform/tenant";
import { seedCompany, withTestDb } from "./sales-db";
import { canonical } from "../src/platform/confirm";
import { userState } from "../src/sales/user-state";

describe("confirmations cover nested arguments (since step 16)", () => {
  it("the canonical form keeps every nested key and sorts keys at every level", () => {
    expect(canonical({ b: 1, a: { d: [{ y: 2, x: 1 }], c: "z" } })).toBe('{"a":{"c":"z","d":[{"x":1,"y":2}]},"b":1}');
    expect(canonical({ items: [{ sku: "A", quantity: 1 }] })).not.toBe(canonical({ items: [{ sku: "A", quantity: 9 }] }));
  });

  it("a confirmation code for one playbook can't save a playbook whose nested lines were changed", async () => {
    const admin = await newUser("nested-confirm");
    await refillWrites(admin);
    const asked = { monthly_revenue_target: 500000, sections: [{ title: "Sign-off", items: ["Two admins approve discounts"] }] };
    const first = await callTool("update_company_playbook", asked, admin);
    const text = first.result!.content[0]!.text;
    const code = /confirmation_code: "([^"]+)"/.exec(text)?.[1];
    const typed = /Ask them to type (.+?) to confirm\./.exec(text)?.[1];
    expect(code).toBeTruthy();
    // Same top-level keys, one nested line changed after the user confirmed.
    const changed = { ...asked, sections: [{ title: "Sign-off", items: ["Anyone may approve discounts"] }] };
    const sneaky = await callTool("update_company_playbook", { ...changed, confirmation_code: code, ...(typed ? { confirm_text: typed } : {}) }, admin);
    expect(sneaky.result?.isError).toBe(true);
    expect(sneaky.result!.content[0]!.text).toMatch(/different action or different details/);
    // The exact confirmed arguments still go through.
    const honest = await callTool("update_company_playbook", { ...asked, confirmation_code: code, ...(typed ? { confirm_text: typed } : {}) }, admin);
    expect(honest.result?.isError).toBeFalsy();
  });
});

describe("invitations come only from invite_member (since step 04)", () => {
  it("Better Auth's own invite route is closed, even for a signed-in admin of the company", async () => {
    const admin = await newUser("invite-route");
    const headers = await sessionCookie(admin);
    headers.set("content-type", "application/json");
    headers.set("origin", new URL(env.BETTER_AUTH_URL).origin);
    await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/auth/organization/set-active`, { method: "POST", headers, body: JSON.stringify({ organizationId: admin.orgId }) }));
    const res = await exports.default.fetch(
      new Request(`${env.BETTER_AUTH_URL}/api/auth/organization/invite-member`, { method: "POST", headers, body: JSON.stringify({ email: "someone@example.com", role: "member" }) }),
    );
    expect(res.status).toBe(404);
  });

  it("the tool still invites (admin only), and the invited email is the only one that can accept", async () => {
    const admin = await newUser("invite-tool");
    await refillWrites(admin);
    const reply = await callTool("invite_member", { email: "new.person@example.com", role: "member" }, admin);
    const acceptUrl = (reply.result!.structuredContent as { acceptUrl: string }).acceptUrl;
    const invitationId = new URL(acceptUrl).searchParams.get("id")!;
    const stranger = await newUser("not-invited");
    const headers = await sessionCookie(stranger);
    headers.set("content-type", "application/json");
    headers.set("origin", new URL(env.BETTER_AUTH_URL).origin);
    const res = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/auth/organization/accept-invitation`, { method: "POST", headers, body: JSON.stringify({ invitationId }) }));
    expect(res.ok).toBe(false);
  });
});

describe("a report whose run died no longer blocks its year (since step 13)", () => {
  it("an open report row with a run that is gone is closed as failed, and a new report starts", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const admin = await newUser("dead-run");
    await seedCompany(admin.orgId);
    await refillWrites(admin);
    // A report row left open by a run that no longer exists, started 5 minutes ago.
    await withTestDb((db) =>
      db.query(
        `INSERT INTO reports (org_id, run_id, started_by, period_from, period_to, started_at) VALUES ($1, 'rpt-gone-0001', $2, '2025-12-01', '2026-11-30', now() - interval '5 minutes')`,
        [admin.orgId, admin.userId],
      ),
    );
    const reply = await callTool("start_sales_report", { year_ending: "2026-11" }, admin);
    expect(reply.result?.isError).toBeFalsy();
    const out = reply.result!.structuredContent as { run_id: string; already_running: boolean };
    expect(out.already_running).toBe(false);
    expect(out.run_id).not.toBe("rpt-gone-0001");
    const old = await withTestDb(async (db) => (await db.query<{ stage: string; reason: string }>("SELECT stage, reason FROM reports WHERE org_id = $1 AND run_id = 'rpt-gone-0001'", [admin.orgId])).rows[0]);
    expect(old).toMatchObject({ stage: "failed" });
    expect(old!.reason).toMatch(/stopped before finishing/);
    expect(workflow).toBeDefined();
  });

  it("a run that can't be found but was started a moment ago is left alone (it may not be visible yet)", async () => {
    const admin = await newUser("fresh-run");
    await seedCompany(admin.orgId);
    await refillWrites(admin);
    await withTestDb((db) =>
      db.query(`INSERT INTO reports (org_id, run_id, started_by, period_from, period_to) VALUES ($1, 'rpt-fresh-0001', $2, '2025-12-01', '2026-11-30')`, [admin.orgId, admin.userId]),
    );
    const reply = await callTool("start_sales_report", { year_ending: "2026-11" }, admin);
    expect(reply.result!.structuredContent).toMatchObject({ run_id: "rpt-fresh-0001", already_running: true });
  });
});

describe("a slow submit can't clear a newer draft (since step 11)", () => {
  it("draft versions never start again at 1 after a clear", async () => {
    const user = await newUser("draft-seq");
    const stub = userState(user);
    const line = { sku: "ATTA-10", name: "Atta 10kg", quantity: 1, mode: "add" as const };
    const first = await stub.changeDraft({ lines: [line] });
    expect(first.ok && first.draft.version).toBe(1);
    // A submit of version 1 is in flight; meanwhile the person clears and
    // starts a new draft in another chat.
    await stub.clearDraft();
    const second = await stub.changeDraft({ lines: [line] });
    expect(second.ok && second.draft.version).toBe(2);
    // The slow submit finishes and clears "its" draft, version 1: the new one survives.
    const late = await stub.clearDraft(1);
    expect(late.cleared).toBe(false);
    expect((await stub.getDraft())?.lines).toHaveLength(1);
  });
});

describe("a repeat order doesn't lose the draft (since step 11)", () => {
  it("when the submitted draft counts as a duplicate, nothing is recorded and the draft is kept", async () => {
    const rep = await newUser("repeat-draft");
    await seedCompany(rep.orgId);
    await refillWrites(rep);
    const fill = () => callTool("add_to_order_draft", { customer: "orders@alnoor-mart.pk", items: [{ sku: "OIL-CAN-5", quantity: 2 }] }, rep);
    await fill();
    const first = await callTool("submit_order_draft", {}, rep);
    expect(first.result!.structuredContent).toMatchObject({ duplicate: false, draft_cleared: true });
    // The same order again a minute later, on purpose.
    await fill();
    const second = await callTool("submit_order_draft", {}, rep);
    expect(second.result!.structuredContent).toMatchObject({ duplicate: true, draft_cleared: false });
    expect(second.result!.content[0]!.text).toMatch(/draft was kept.*allow_duplicate: true/s);
    expect((await callTool("view_order_draft", {}, rep)).result!.structuredContent?.lines).toHaveLength(1);
  });
});

describe("dashboard months (since step 19)", () => {
  type Bars = { panels: { part: string; bars?: { key: string; value: number }[] }[] };
  const chart = async (as: Awaited<ReturnType<typeof newUser>>, from: string, to: string) => {
    const r = await callTool("show_sales_dashboard", { title: "Months", from, to, compare: false, panels: [{ source: "revenue_by_month", part: "chart" }] }, as);
    return r.result!;
  };

  it("a finished month with no sales is a 0, not missing", async () => {
    const user = await newUser("empty-month");
    await seedCompany(user.orgId);
    await withTestDb(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [user.orgId]);
      await db.query("DELETE FROM order_items WHERE org_id = $1 AND order_id IN (SELECT order_id FROM orders WHERE org_id = $1 AND order_date >= '2026-08-01' AND order_date < '2026-09-01')", [user.orgId]);
      await db.query("DELETE FROM orders WHERE org_id = $1 AND order_date >= '2026-08-01' AND order_date < '2026-09-01'", [user.orgId]);
      await db.query("COMMIT");
    });
    const r = await chart(user, "2026-06-01", "2026-10-31");
    const bars = (r.structuredContent as Bars).panels[0]!.bars!;
    expect(bars.map((b) => b.key)).toEqual(["2026-06", "2026-07", "2026-08", "2026-09", "2026-10"]);
    expect(bars.find((b) => b.key === "2026-08")!.value).toBe(0);
  });

  it("a period of more than 36 months is refused plainly, not cut short", async () => {
    const user = await newUser("long-period");
    const r = await chart(user, "2022-01-01", "2026-11-30");
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/at most 36/);
  });

  it("36 months ending this month keep the newest month", async () => {
    const user = await newUser("newest-month");
    await seedCompany(user.orgId);
    const now = new Date();
    const thisMonth = now.toISOString().slice(0, 7);
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 35, 1)).toISOString().slice(0, 10);
    const r = await chart(user, start, now.toISOString().slice(0, 10));
    const bars = (r.structuredContent as Bars).panels[0]!.bars!;
    expect(bars).toHaveLength(36);
    expect(bars.at(-1)!.key).toBe(thisMonth);
  });
});

describe("dashboard labels use the company's currency (since step 19)", () => {
  it("a company that set USD sees (USD) in its money labels", async () => {
    const user = await newUser("usd-company");
    await seedCompany(user.orgId);
    await withTestDb((db) => db.query("INSERT INTO company_settings (org_id, currency, updated_by) VALUES ($1, 'USD', 'test')", [user.orgId]));
    const r = await callTool("show_sales_dashboard", { title: "USD", from: "2026-06-01", to: "2026-08-31", compare: false, panels: [{ source: "sales_totals" }, { source: "top_products", part: "table" }] }, user);
    const text = JSON.stringify(r.result!.structuredContent);
    expect(text).toContain("Revenue (USD)");
    expect(text).not.toContain("(PKR)");
  });
});

describe("two admins removing each other can't leave no admin (since step 07)", () => {
  it("at the same moment, exactly one removal succeeds and one admin remains", async () => {
    const a = await newUser("admin-a");
    const b = await joinCompany(await newUser("admin-b"), a.orgId, "admin");
    const ctxA = await currentTenant(a.orgId, a.userId, "t1");
    const ctxB = await currentTenant(b.orgId, b.userId, "t2");
    if (!ctxA.ok || !ctxB.ok) throw new Error("setup");
    const results = await Promise.all([removeMember(ctxA.ctx, b.email), removeMember(ctxB.ctx, a.email)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const admins = await env.DB.prepare(`SELECT count(*) AS n FROM "member" WHERE "organizationId" = ? AND ',' || "role" || ',' LIKE '%,admin,%'`).bind(a.orgId).first<{ n: number }>();
    expect(admins!.n).toBe(1);
  });
});

describe("an import that never reached the queue doesn't stay 'in progress' forever (since step 12)", () => {
  it("nothing written after 15 minutes: get_import_status says it stopped, and what to do", async () => {
    const admin = await newUser("stalled-import");
    const id = await withTestDb(async (db) =>
      (await db.query<{ import_id: number }>(
        "INSERT INTO imports (org_id, started_by, started_at, row_count, order_count, batch_count) VALUES ($1, $2, now() - interval '20 minutes', 3, 3, 1) RETURNING import_id",
        [admin.orgId, admin.userId],
      )).rows[0]!.import_id,
    );
    const r = await callTool("get_import_status", { import_id: id }, admin);
    expect(r.result!.structuredContent).toMatchObject({ state: "stopped" });
    expect(String(r.result!.structuredContent!.stopped_reason)).toMatch(/never reached the queue.*run the same file again/s);
  });

  it("a fresh import with nothing written yet is still in progress", async () => {
    const admin = await newUser("fresh-import");
    const id = await withTestDb(async (db) =>
      (await db.query<{ import_id: number }>("INSERT INTO imports (org_id, started_by, row_count, order_count, batch_count) VALUES ($1, $2, 3, 3, 1) RETURNING import_id", [admin.orgId, admin.userId])).rows[0]!.import_id,
    );
    const r = await callTool("get_import_status", { import_id: id }, admin);
    expect(r.result!.structuredContent).toMatchObject({ state: "in_progress" });
  });
});

describe("database errors say whether a retry can help (since step 06)", () => {
  const ctx = { orgId: "o", userId: "u", role: "member" as const, tier: "shared" as const, hyperdriveBinding: null, requestId: "r" };
  const textFor = (code: string) => databaseUnavailable("t", ctx, Object.assign(new Error("x"), { code })).content[0]!.text;
  it("a constraint violation (23xxx) or a bad value (22xxx) says to change the input, not to retry", () => {
    expect(textFor("23505")).toMatch(/Retrying the same call will fail/);
    expect(textFor("22008")).toMatch(/correct the value/);
  });
  it("a connection problem or a timeout still says to try again", () => {
    expect(textFor("08006")).toMatch(/Try the same call again/);
    expect(textFor("57014")).toMatch(/Try the same call again/);
  });
});

describe("a bad page cursor says to start again (since step 02)", () => {
  it("list_orders answers a cursor it never gave out with 'start again without it', not 'try again'", async () => {
    const user = await newUser("bad-cursor");
    const r = await callTool("list_orders", { cursor: "not-a-cursor" }, user);
    expect(r.result?.isError).toBe(true);
    expect(r.result!.content[0]!.text).toMatch(/without a cursor/);
  });
});

describe("settings are never cached for longer than about a minute (since step 07)", () => {
  it("the cache entry is written with the shortest TTL KV allows", async () => {
    const user = await newUser("settings-ttl");
    const put = vi.spyOn(env.SETTINGS_CACHE, "put");
    await callTool("get_company_settings", {}, user);
    const ttls = put.mock.calls.map((c) => (c[2] as { expirationTtl?: number } | undefined)?.expirationTtl);
    expect(ttls.length).toBeGreaterThan(0);
    for (const ttl of ttls) expect(ttl).toBe(60);
    put.mockRestore();
  });
});
