// Step 21: CSV imports through the queue (SPEC.md 7.1). The queue is
// captured (vi.spyOn on env.IMPORTS.sendBatch) and the consumer is called
// directly, so each test controls exactly when, how often and as whom a
// batch runs: twice (at-least-once delivery), after the importer was
// removed or demoted, after the plan lapsed, or from the dead-letter queue.
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, type RpcReply, type ToolResult } from "../helpers";
import { joinCompany, newUser, sessionCookie, type TestUser } from "../users";
import { consumeDeadLetter, consumeImportBatch } from "../../src/inventory/imports/consumer";
import type { ImportMessage } from "../../src/inventory/imports/start";
import { seedDemo, withInvDb } from "./db";

let sent: ImportMessage[] = [];
beforeEach(() => {
  sent = [];
  vi.spyOn(env.IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages as Iterable<MessageSendRequest<ImportMessage>>) sent.push(m.body);
    return undefined as never;
  });
});
afterEach(() => vi.restoreAllMocks());

const text = (r: RpcReply<ToolResult>) => r.result!.content[0]!.text;
const runAll = async () => {
  const batch = [...sent];
  sent.length = 0;
  for (const m of batch) await consumeImportBatch(m);
  return batch;
};
const onHand = (orgId: string, sku: string) =>
  withInvDb(async (db) => (await db.query<{ n: number }>("SELECT coalesce(l.on_hand, 0) AS n FROM products p LEFT JOIN stock_levels l USING (org_id, product_id) WHERE p.org_id = $1 AND p.sku = $2", [orgId, sku])).rows[0]?.n ?? null);
const check = async (user: TestUser, id: number) => (await callTool("check_import", { import_id: id }, user)).result!.structuredContent as { state: string; counts: Record<string, number>; problems: { row: number; outcome: string; reason: string }[]; stopped_reason: string | null };

async function company(name: string, plan?: "free" | "inventory" | "enterprise") {
  const owner = await newUser(name, plan ? { plan } : {});
  await seedDemo(owner.orgId, "ridgeline");
  return owner;
}

describe("a price list", () => {
  it("updates costs, creates new SKUs, and reports unknown suppliers and formula cells by row", async () => {
    const owner = await company("imp-price");
    const csv = [
      "supplier,supplier_sku,sku,name,unit_cost,pack_size",
      "Summit Pipe & Fitting,SUM-9001,PEX-ELB-050,PEX elbow 1/2,0.91,25",
      "Summit Pipe & Fitting,SUM-9002,PEX-ELB-100,PEX elbow 1 inch,2.40,10",
      "Nobody Supply,X-1,PEX-ELB-050,PEX elbow,0.10,1",
      'Summit Pipe & Fitting,SUM-9003,EVIL-1,"=HYPERLINK(""http://x"")",1,1',
    ].join("\n");
    const started = await callTool("import_inventory_file", { kind: "price_list", csv }, owner);
    const id = started.result!.structuredContent!.import_id as number;
    expect(text(started)).toMatch(/^Import \d+ started: 4 row\(s\), 3 queued in 1 batch\(es\), 1 refused by the checks/);
    expect(await check(owner, id)).toMatchObject({ state: "in_progress", counts: { failed: 1, waiting: 3 } });
    await runAll();
    const done = await check(owner, id);
    expect(done).toMatchObject({ state: "finished", counts: { imported: 2, failed: 2, waiting: 0 } });
    expect(done.problems.map((p) => p.row)).toEqual([3, 4]);
    expect(done.problems[0]!.reason).toMatch(/No supplier named "Nobody Supply"/);
    expect(done.problems[1]!.reason).toMatch(/formula/);
    const cost = await withInvDb(async (db) =>
      (await db.query("SELECT si.unit_cost::text AS c, si.supplier_sku FROM supplier_items si JOIN products p USING (org_id, product_id) WHERE si.org_id = $1 AND p.sku = 'PEX-ELB-050'", [owner.orgId])).rows[0],
    );
    expect(cost).toEqual({ c: "0.91", supplier_sku: "SUM-9001" });
    expect(await onHand(owner.orgId, "PEX-ELB-100")).toBe(0); // a new product, nothing on the shelf yet
  });
});

describe("sales from the till", () => {
  it("one sale per (reference, sku), summed; a batch delivered twice, or the same file again, moves stock once", async () => {
    const owner = await company("imp-sales");
    const before = (await onHand(owner.orgId, "WAXRING"))!;
    const csv = ["date,sku,qty,reference", "2026-12-01,WAXRING,2,R-100", "2026-12-01,waxring,1,R-100", "2026-12-01,WAXRING,4,R-101", "2026-12-01,NOPE-1,1,R-101"].join("\n");
    const first = await callTool("import_inventory_file", { kind: "sales", csv }, owner);
    const id = first.result!.structuredContent!.import_id as number;
    const batch = await runAll();
    for (const m of batch) await consumeImportBatch(m); // the queue delivers it again
    expect(await onHand(owner.orgId, "WAXRING")).toBe(before - 7);
    expect(await check(owner, id)).toMatchObject({ state: "finished", counts: { imported: 3, failed: 1 } });
    // The same file next morning (someone re-ran the export): nothing moves.
    const again = await callTool("import_inventory_file", { kind: "sales", csv }, owner);
    await runAll();
    expect(await onHand(owner.orgId, "WAXRING")).toBe(before - 7);
    expect((await check(owner, again.result!.structuredContent!.import_id as number)).counts.already_imported).toBe(3);
  });
});

describe("a stock count", () => {
  it("records the difference from the books", async () => {
    const owner = await company("imp-count");
    const before = (await onHand(owner.orgId, "FLUX-2"))!;
    await callTool("import_inventory_file", { kind: "count", csv: `sku,counted_qty\nFLUX-2,${before + 5}` }, owner);
    await runAll();
    expect(await onHand(owner.orgId, "FLUX-2")).toBe(before + 5);
  });
});

describe("who may import, and when it stops", () => {
  it("a member can't start an import", async () => {
    const owner = await company("imp-member");
    const clerk = await joinCompany(await newUser("imp-clerk"), owner.orgId, "member");
    expect(text(await callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nFLUX-2,1" }, clerk))).toMatch(/^Permission denied \(403\)/);
  });

  it("an importer removed before their batch runs: the rows are refused and nothing is written", async () => {
    const owner = await company("imp-removed");
    const importer = await joinCompany(await newUser("imp-leaver"), owner.orgId, "admin");
    const before = (await onHand(owner.orgId, "FLUX-2"))!;
    const started = await callTool("import_inventory_file", { kind: "count", csv: `sku,counted_qty\nFLUX-2,${before + 50}` }, importer);
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(importer.userId, owner.orgId).run();
    await runAll();
    expect(await onHand(owner.orgId, "FLUX-2")).toBe(before);
    const r = await check(owner, started.result!.structuredContent!.import_id as number);
    expect(r).toMatchObject({ state: "stopped", counts: { refused: 1 }, stopped_reason: "The person who started this import is no longer a member of the company." });
  });

  it("an importer demoted to member before their batch runs: refused the same way", async () => {
    const owner = await company("imp-demoted");
    const importer = await joinCompany(await newUser("imp-demote"), owner.orgId, "admin");
    const started = await callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nFLUX-2,1" }, importer);
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`).bind(importer.userId, owner.orgId).run();
    await runAll();
    expect((await check(owner, started.result!.structuredContent!.import_id as number)).stopped_reason).toBe("The person who started this import is no longer an admin.");
  });

  it("a plan that lapsed before the batch: new products past the limit are refused, cost updates still go through", async () => {
    const owner = await company("imp-lapsed"); // Enterprise while starting
    // 100 stocked products: exactly Free's limit.
    await withInvDb((db) =>
      db.query("INSERT INTO products (org_id, sku, name) SELECT $1, 'FILL-' || g, 'Filler ' || g FROM generate_series(1, 100 - (SELECT count(*) FROM products WHERE org_id = $1 AND stocked)::int) g", [owner.orgId]),
    );
    const csv = ["supplier,supplier_sku,sku,name,unit_cost,pack_size", "Summit Pipe & Fitting,S1,PEX-ELB-050,PEX elbow,0.95,25", "Summit Pipe & Fitting,S2,BRAND-NEW-1,Brand new,1,1"].join("\n");
    const started = await callTool("import_inventory_file", { kind: "price_list", csv }, owner);
    await withInvDb((db) => db.query("UPDATE billing_accounts SET plan = 'free', status = 'canceled' WHERE org_id = $1", [owner.orgId]));
    await runAll();
    const r = await check(owner, started.result!.structuredContent!.import_id as number);
    expect(r.counts).toMatchObject({ imported: 1, refused: 1 });
    expect(r.problems[0]!.reason).toMatch(/^Plan limit reached: the Free plan allows 100 stocked products/);
  });

  it("a batch that keeps failing ends in the dead-letter queue: its rows are marked failed and the run stopped", async () => {
    const owner = await company("imp-dlq");
    const started = await callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nFLUX-2,1\nDOPE-4,2" }, owner);
    for (const m of [...sent]) await consumeDeadLetter(m);
    const r = await check(owner, started.result!.structuredContent!.import_id as number);
    expect(r).toMatchObject({ state: "stopped", counts: { failed: 2, waiting: 0 } });
    expect(r.problems[0]!.reason).toMatch(/failed 5 times/);
  });
});

describe("the plan's imports per month", () => {
  it("Free allows 2; the third is refused before anything is queued", async () => {
    const owner = await newUser("imp-free", { plan: "free" });
    for (let i = 0; i < 2; i++) expect((await callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nX,1" }, owner)).result!.isError).toBeFalsy();
    const third = await callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nX,1" }, owner);
    expect(text(third)).toMatch(/^Plan limit reached: the Free plan allows 2 imports this month/);
    expect(sent).toHaveLength(2);
  });

  it("two imports at once for the last slot: exactly one starts (the billing row is locked)", async () => {
    const owner = await newUser("imp-race", { plan: "free" });
    await callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nX,1" }, owner);
    const both = await Promise.all([1, 2].map(() => callTool("import_inventory_file", { kind: "count", csv: "sku,counted_qty\nX,1" }, owner)));
    expect(both.filter((r) => !r.result!.isError)).toHaveLength(1);
  });
});

describe("big files: the one-time upload link", () => {
  const upload = async (cookie: Headers, body: unknown) => {
    const headers = new Headers(cookie);
    headers.set("content-type", "application/json");
    headers.set("origin", new URL(env.BETTER_AUTH_URL).origin);
    const res = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/imports/upload`, { method: "POST", headers, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as { message: string; importId?: number } };
  };

  it("no csv, or more than 200 rows: a link instead; it works once, only for the person it was made for", async () => {
    const owner = await company("imp-link");
    const big = ["sku,counted_qty", ...Array.from({ length: 201 }, () => "FLUX-2,3")].join("\n");
    const r = await callTool("import_inventory_file", { kind: "count", csv: big }, owner);
    const url = new URL(r.result!.structuredContent!.upload_url as string);
    expect(url.pathname).toBe("/imports");
    expect(text(r)).toMatch(/more than 200 rows/);
    const token = url.searchParams.get("token")!;
    const other = await joinCompany(await newUser("imp-other-admin"), owner.orgId, "admin");
    expect((await upload(await sessionCookie(other), { company: owner.orgId, token, csv: big })).status).toBe(403);
    const ok = await upload(await sessionCookie(owner), { company: owner.orgId, token, csv: big });
    expect(ok.status).toBe(200);
    expect(ok.body.importId).toBeGreaterThan(0);
    expect((await upload(await sessionCookie(owner), { company: owner.orgId, token, csv: big })).body.message).toMatch(/has been used/);
  });

  it("a POST from another site is refused before anything is read", async () => {
    const owner = await company("imp-origin");
    const headers = await sessionCookie(owner);
    headers.set("content-type", "application/json");
    headers.set("origin", "https://evil.example");
    const res = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/imports/upload`, { method: "POST", headers, body: "{}" }));
    expect(res.status).toBe(403);
  });
});
