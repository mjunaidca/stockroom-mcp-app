// Step 21: plan limits (SPEC.md 7.2): people, stocked products and imports a
// month, counted by query with the billing row locked. (Imports per month are
// tested in imports.test.ts.)
import { describe, expect, it } from "vitest";
import { callTool } from "../helpers";
import { newUser } from "../users";
import { seedDemo, withInvDb } from "./db";

type Usage = Record<"users" | "stocked_products" | "imports_this_month", { used: number; limit: number }>;

describe("get_my_plan shows what each limit allows and how much is used", () => {
  it("Free: 2 people, 100 stocked products, 2 imports a month", async () => {
    const owner = await newUser("plan-view", { plan: "free" });
    await seedDemo(owner.orgId, "gulf");
    const r = (await callTool("get_my_plan", {}, owner)).result!;
    expect(r.structuredContent).toMatchObject({ plan: "free", plan_name: "Free", can_manage: true });
    expect(r.structuredContent!.usage as Usage).toEqual({
      users: { used: 1, limit: 2 },
      stocked_products: { used: 29, limit: 100 },
      imports_this_month: { used: 0, limit: 2 },
    });
    expect(r.content[0]!.text).toMatch(/^Free plan \(\$0\): 1 of 2 people, 29 of 100 stocked products, 0 of 2 imports this month/);
  });
});

describe("stocked products", () => {
  it("at the limit, a new stocked product is refused with the upgrade path; a special-order one is fine", async () => {
    const owner = await newUser("plan-products", { plan: "free" });
    await withInvDb((db) => db.query("INSERT INTO products (org_id, sku, name) SELECT $1, 'P-' || g, 'Product ' || g FROM generate_series(1, 100) g", [owner.orgId]));
    const r = await callTool("save_product", { sku: "ONE-MORE", name: "One more" }, owner);
    expect(r.result!.isError).toBe(true);
    expect(r.result!.content[0]!.text).toMatch(/^Plan limit reached: the Free plan allows 100 stocked products, and this company has 100\. Nothing was changed\. The Inventory plan \(\$79 a month\) allows 10,000/);
    expect((await callTool("save_product", { sku: "SPECIAL-1", name: "Special order", stocked: false }, owner)).result!.isError).toBeFalsy();
    expect((await callTool("save_product", { sku: "SPECIAL-1", stocked: true }, owner)).result!.content[0]!.text).toMatch(/^Plan limit reached/);
  });

  it("two new products at once for the last slot: exactly one is created", async () => {
    const owner = await newUser("plan-race", { plan: "free" });
    await withInvDb((db) => db.query("INSERT INTO products (org_id, sku, name) SELECT $1, 'P-' || g, 'Product ' || g FROM generate_series(1, 99) g", [owner.orgId]));
    const both = await Promise.all(["RACE-A", "RACE-B"].map((sku) => callTool("save_product", { sku, name: sku }, owner)));
    expect(both.filter((r) => !r.result!.isError)).toHaveLength(1);
  });
});

describe("people", () => {
  it("Free allows 2 people: the owner and one invitation; re-inviting the same person takes no new seat", async () => {
    const owner = await newUser("plan-people", { plan: "free" });
    expect((await callTool("invite_member", { email: "first@example.com" }, owner)).result!.isError).toBeFalsy();
    expect((await callTool("invite_member", { email: "first@example.com" }, owner)).result!.isError).toBeFalsy();
    const r = await callTool("invite_member", { email: "second@example.com" }, owner);
    expect(r.result!.content[0]!.text).toMatch(/^Plan limit reached: the Free plan allows 2 people \(members and open invitations\)/);
  });

  it("the Inventory plan allows 10", async () => {
    const owner = await newUser("plan-inv", { plan: "inventory" });
    for (let i = 0; i < 9; i++) expect((await callTool("invite_member", { email: `p${i}@example.com` }, owner)).result!.isError, `invite ${i}`).toBeFalsy();
    expect((await callTool("invite_member", { email: "p9@example.com" }, owner)).result!.content[0]!.text).toMatch(/Inventory plan allows 10 people/);
  });
});
