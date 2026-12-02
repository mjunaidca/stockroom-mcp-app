// Step 21: the purchase-order rules (src/inventory/purchasing/rules.ts), no
// database. The table walk at the top proves "no other transitions": every
// action from every status is either in TRANSITIONS or refused.
import { describe, expect, it } from "vitest";
import { decide, expectedOn, isLate, planReceipt, PO_STATUSES, TRANSITIONS, type Actor, type PoAction, type PoFacts } from "../../src/inventory/purchasing/rules";

const ACTIONS: PoAction[] = ["submit", "approve", "reject", "send", "receive", "cancel", "close_short"];
const company = { approvalLimit: 2500, otherAdmins: 1 };
const owner: Actor = { userId: "u-owner", role: "owner" };
const admin: Actor = { userId: "u-admin", role: "admin" };
const staff: Actor = { userId: "u-staff", role: "member" };
const po = (over: Partial<PoFacts> = {}): PoFacts => ({ poNumber: "PO-7", status: "draft", createdBy: "u-staff", total: 1200, lineCount: 3, received: 0, ...over });
// Everything a valid call could need, so only the status decides in the walk.
const everything = { reason: "a reason", allLinesFull: true };

describe("the transition table (SPEC.md 3.3)", () => {
  it("only the listed moves exist: every other action from every status is refused", () => {
    for (const status of PO_STATUSES) {
      for (const action of ACTIONS) {
        const listed = TRANSITIONS.some((t) => t.action === action && t.from.includes(status));
        const d = decide(action, po({ status, total: 100 }), owner, company, everything);
        expect({ status, action, ok: d.ok }).toEqual({ status, action, ok: listed });
      }
    }
  });

  it("received and cancelled are final", () => {
    for (const status of ["received", "cancelled"] as const) {
      const d = decide("send", po({ status }), owner, company);
      expect(d).toEqual({ ok: false, reason: `PO-7 is ${status}, so it can't be sent. It is closed.` });
    }
  });

  it("a refused move says what IS possible from here", () => {
    const d = decide("send", po({ status: "submitted" }), admin, company);
    expect(d.ok).toBe(false);
    expect(d.reason).toBe("PO-7 is submitted, so it can't be sent. From submitted it can only be: approve, reject, cancel.");
  });

  it("each move lands where the table says", () => {
    for (const t of TRANSITIONS) {
      for (const from of t.from) {
        const d = decide(t.action, po({ status: from, total: 100 }), owner, company, everything);
        expect(d.ok && t.to.includes(d.to), `${t.action} from ${from}`).toBe(true);
      }
    }
  });
});

describe("who may do what", () => {
  it("members draft, submit, send and receive; only admins approve, reject, cancel and close short", () => {
    expect(decide("submit", po(), staff, company).ok).toBe(true);
    expect(decide("send", po({ status: "approved" }), staff, company).ok).toBe(true);
    expect(decide("receive", po({ status: "sent" }), staff, company, { allLinesFull: false }).ok).toBe(true);
    for (const [action, status] of [["approve", "submitted"], ["reject", "submitted"], ["cancel", "draft"], ["close_short", "partly_received"]] as const) {
      const d = decide(action, po({ status, total: 9000 }), staff, company, everything);
      expect(d.ok, action).toBe(false);
      expect(d.reason, action).toMatch(/^Permission denied \(403\): only a company admin or above/);
    }
  });
});

describe("submit and the approval limit", () => {
  it("at or under the limit is approved at once; above it waits for an admin", () => {
    expect(decide("submit", po({ total: 2500 }), staff, company)).toMatchObject({ ok: true, to: "approved" });
    const over = decide("submit", po({ total: 2500.01 }), staff, company);
    expect(over).toMatchObject({ ok: true, to: "submitted" });
    expect(over.reason).toBe("total 2500.01 is over the 2500.00 approval limit, so it waits for an admin to approve it");
  });

  it("an empty draft can't be submitted", () => {
    expect(decide("submit", po({ lineCount: 0 }), staff, company)).toEqual({ ok: false, reason: "PO-7 has no lines yet. Add at least one item before submitting it." });
  });
});

describe("approve: nobody approves their own PO above the limit", () => {
  const big = po({ status: "submitted", total: 9000, createdBy: "u-admin" });

  it("another admin approves it, with a confirmation because it is above the limit", () => {
    const d = decide("approve", po({ status: "submitted", total: 9000 }), admin, company);
    expect(d).toMatchObject({ ok: true, to: "approved", confirm: true });
  });

  it("the admin who created it can't", () => {
    const d = decide("approve", big, admin, company);
    expect(d.ok).toBe(false);
    expect(d.reason).toContain("another admin, who didn't make it, must approve it");
  });

  it("an owner who created it can't either while another admin exists...", () => {
    expect(decide("approve", { ...big, createdBy: "u-owner" }, owner, { approvalLimit: 2500, otherAdmins: 1 }).ok).toBe(false);
  });

  it("...but may when the company has no other admin (the spec's one exception)", () => {
    expect(decide("approve", { ...big, createdBy: "u-owner" }, owner, { approvalLimit: 2500, otherAdmins: 0 })).toMatchObject({ ok: true, confirm: true });
  });

  it("an admin alone in the company still can't: the exception is for owners", () => {
    expect(decide("approve", big, admin, { approvalLimit: 2500, otherAdmins: 0 }).ok).toBe(false);
  });

  it("if the limit was raised since it was submitted, approving needs no confirmation", () => {
    expect(decide("approve", po({ status: "submitted", total: 2000 }), admin, company)).toMatchObject({ ok: true, confirm: false });
  });
});

describe("reject, cancel, close short", () => {
  it("reject needs a reason and goes back to a draft", () => {
    expect(decide("reject", po({ status: "submitted" }), admin, company).ok).toBe(false);
    expect(decide("reject", po({ status: "submitted" }), admin, company, { reason: "Wrong supplier" })).toMatchObject({ ok: true, to: "draft" });
  });

  it("cancel: only with nothing received, with a reason, and always confirmed", () => {
    expect(decide("cancel", po({ status: "sent" }), admin, company, { reason: "Ordered twice" })).toMatchObject({ ok: true, to: "cancelled", confirm: true });
    const d = decide("cancel", po({ status: "sent", received: 4 }), admin, company, { reason: "x" });
    expect(d).toEqual({ ok: false, reason: "PO-7 has already received 4 units, so it can't be cancelled. An admin can close it short instead." });
    expect(decide("cancel", po({ status: "partly_received" }), admin, company, { reason: "x" }).ok).toBe(false);
    expect(decide("cancel", po(), admin, company).ok).toBe(false);
  });

  it("close short: an admin, from partly received, with a reason", () => {
    expect(decide("close_short", po({ status: "partly_received" }), admin, company, { reason: "Discontinued" })).toMatchObject({ ok: true, to: "received" });
    expect(decide("close_short", po({ status: "partly_received" }), admin, company).ok).toBe(false);
  });
});

describe("late (computed on read)", () => {
  it("sent or partly received, and today past the expected date", () => {
    expect(isLate({ status: "sent", expectedOn: "2026-11-30" }, "2026-12-01")).toBe(true);
    expect(isLate({ status: "partly_received", expectedOn: "2026-11-30" }, "2026-12-01")).toBe(true);
    expect(isLate({ status: "sent", expectedOn: "2026-12-01" }, "2026-12-01")).toBe(false); // due today isn't late
    expect(isLate({ status: "approved", expectedOn: "2026-11-01" }, "2026-12-01")).toBe(false);
    expect(isLate({ status: "received", expectedOn: "2026-11-01" }, "2026-12-01")).toBe(false);
    expect(isLate({ status: "sent", expectedOn: null }, "2026-12-01")).toBe(false);
  });

  it("expected = the send date + the supplier's lead time, across months and years", () => {
    expect(expectedOn("2026-12-01", 9)).toBe("2026-12-10");
    expect(expectedOn("2026-12-28", 7)).toBe("2027-01-04");
    expect(expectedOn("2026-12-01", 0)).toBe("2026-12-01");
  });
});

describe("receiving (SPEC.md 3.4)", () => {
  it("all lines full -> received; any short -> partly received", () => {
    expect(planReceipt([{ sku: "A", ordered: 10, receivedBefore: 4, receivingNow: 6 }]).allLinesFull).toBe(true);
    expect(planReceipt([{ sku: "A", ordered: 10, receivedBefore: 0, receivingNow: 6 }, { sku: "B", ordered: 5, receivedBefore: 0, receivingNow: 5 }]).allLinesFull).toBe(false);
  });

  it("over-delivery is accepted and named", () => {
    const plan = planReceipt([{ sku: "A", ordered: 10, receivedBefore: 8, receivingNow: 5 }]);
    expect(plan.allLinesFull).toBe(true);
    expect(plan.overDelivered).toEqual([{ sku: "A", extra: 3 }]);
    expect(plan.notes).toEqual(["A: 3 more than ordered arrived; accepted."]);
  });
});
