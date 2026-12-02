// Step 21: the purchase-order rules (SPEC.md 3.3 states, 3.4 receiving), as
// pure functions. The transition table below is DATA: the only moves a PO can
// make, who may make each one, and what else must be true. Every PO tool asks
// decide() before it writes, so there is exactly one place that says what is
// allowed, and test/rules/purchasing.test.ts walks the whole table.

export const PO_STATUSES = ["draft", "submitted", "approved", "sent", "partly_received", "received", "cancelled"] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

// owner > admin > member. The platform's Role has no owner yet (Prompt G
// adds it); the rules are written for the spec's three.
export type ActorRole = "member" | "admin" | "owner";
const RANK: Record<ActorRole, number> = { member: 1, admin: 2, owner: 3 };
export const atLeast = (role: ActorRole, needed: ActorRole) => RANK[role] >= RANK[needed];

export type PoAction = "submit" | "approve" | "reject" | "send" | "receive" | "cancel" | "close_short";

export interface Transition {
  action: PoAction;
  from: readonly PoStatus[];
  // Where it goes. Two actions have a choice, made by decide(): submit
  // (approved at or under the limit, else submitted) and receive (received
  // when every line is full, else partly_received).
  to: readonly PoStatus[];
  who: ActorRole;
  confirm: "never" | "above_limit" | "always";
  note: string;
}

// "new -> draft" is not here: a draft is created (or added to) by
// draft_purchase_order, one open draft per supplier, enforced by the
// database's partial unique index.
export const TRANSITIONS: readonly Transition[] = [
  { action: "submit", from: ["draft"], to: ["submitted", "approved"], who: "member", confirm: "never", note: "needs at least one line; at or under the approval limit it is approved at once" },
  { action: "approve", from: ["submitted"], to: ["approved"], who: "admin", confirm: "above_limit", note: "nobody who made it (created it, drafted lines on it or submitted it) approves it when it needs a manager, unless they are the owner and the company has no other admin" },
  { action: "reject", from: ["submitted"], to: ["draft"], who: "admin", confirm: "never", note: "back to a draft, with a reason the creator sees" },
  { action: "send", from: ["approved"], to: ["sent"], who: "member", confirm: "never", note: "sets the sent date; expected = today + the supplier's lead time" },
  { action: "receive", from: ["sent", "partly_received"], to: ["partly_received", "received"], who: "member", confirm: "never", note: "only through receive_delivery" },
  { action: "close_short", from: ["partly_received"], to: ["received"], who: "admin", confirm: "never", note: "stop waiting for the rest, with a reason" },
  { action: "cancel", from: ["draft", "submitted", "approved", "sent"], to: ["cancelled"], who: "admin", confirm: "always", note: "only while nothing has been received; destructive" },
];

export interface PoFacts {
  poNumber: string;
  status: PoStatus;
  createdBy: string;
  total: number;
  lineCount: number;
  // Units received across all lines so far.
  received: number;
  // Everyone who drafted lines on it or submitted it (review round 3: the
  // draft is shared, so the creator alone is not who "made" it).
  contributors?: string[];
  submittedBy?: string | null;
}

export interface Actor {
  userId: string;
  role: ActorRole;
}

export interface CompanyFacts {
  approvalLimit: number;
  // Admins and owners in the company OTHER than the actor (for the
  // "approve your own PO" exception).
  otherAdmins: number;
  // This supplier's orders approved WITHOUT a manager (at or under the limit)
  // in the last 7 days, not counting this PO (review round 3: ten orders of
  // $2,400 used to need no manager).
  recentAutoApproved?: { total: number; poNumbers: string[] };
}

// How far back orders approved without a manager count toward the limit.
export const AUTO_APPROVAL_WINDOW_DAYS = 7;

export type PoDecision =
  | { ok: true; to: PoStatus; confirm: boolean; reason: string }
  | { ok: false; reason: string };

const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const words = (s: string) => s.replace("_", " ");

// The one question every PO tool asks before it writes.
export function decide(action: PoAction, po: PoFacts, actor: Actor, company: CompanyFacts, extra: { reason?: string; allLinesFull?: boolean } = {}): PoDecision {
  const t = TRANSITIONS.find((x) => x.action === action)!;
  if (!t.from.includes(po.status)) {
    const allowed = TRANSITIONS.filter((x) => x.from.includes(po.status)).map((x) => x.action);
    return {
      ok: false,
      reason: `${po.poNumber} is ${words(po.status)}, so it can't be ${pastTense(action)}.` + (allowed.length ? ` From ${words(po.status)} it can only be: ${allowed.map(words).join(", ")}.` : " It is closed."),
    };
  }
  if (!atLeast(actor.role, t.who)) {
    return { ok: false, reason: `Permission denied (403): only a company ${t.who} or above can ${words(action)} a purchase order, and your role is ${actor.role}.` };
  }
  const limit = company.approvalLimit;
  const overLimit = po.total > limit;
  // The supplier's week: this order plus the ones approved without a manager
  // in the last 7 days. Over the limit together, it needs a manager too.
  const recent = company.recentAutoApproved;
  const weekTotal = po.total + (recent?.total ?? 0);
  const overWeek = !overLimit && recent !== undefined && recent.poNumbers.length > 0 && weekTotal > limit;
  const weekWords = () => `with this supplier's orders approved without a manager in the last ${AUTO_APPROVAL_WINDOW_DAYS} days (${recent!.poNumbers.join(", ")}: ${money(recent!.total)}) it comes to ${money(weekTotal)}, over the ${money(limit)} approval limit`;
  switch (action) {
    case "submit": {
      if (po.lineCount === 0) return { ok: false, reason: `${po.poNumber} has no lines yet. Add at least one item before submitting it.` };
      if (overLimit) return { ok: true, to: "submitted", confirm: false, reason: `total ${money(po.total)} is over the ${money(limit)} approval limit, so it waits for an admin to approve it` };
      if (overWeek) return { ok: true, to: "submitted", confirm: false, reason: `total ${money(po.total)} is under the limit, but ${weekWords()}, so it waits for an admin to approve it` };
      return { ok: true, to: "approved", confirm: false, reason: `total ${money(po.total)} is at or under the ${money(limit)} approval limit, so it is approved at once` };
    }
    case "approve": {
      const needsManager = overLimit || overWeek;
      // Anyone who made it: created it, drafted lines on it, or submitted it.
      const role =
        po.submittedBy === actor.userId ? "submitted" : po.createdBy === actor.userId ? "created" : po.contributors?.includes(actor.userId) ? "added lines to" : null;
      if (needsManager && role && !(actor.role === "owner" && company.otherAdmins === 0)) {
        return {
          ok: false,
          reason: `You ${role} ${po.poNumber}, and ${overLimit ? `its total ${money(po.total)} is over the ${money(limit)} approval limit` : weekWords()}: another admin, who didn't make it, must approve it.` +
            (actor.role === "owner" ? "" : " (Only an owner of a company with no other admin may approve their own.)"),
        };
      }
      if (!needsManager) return { ok: true, to: "approved", confirm: false, reason: "approved" };
      return { ok: true, to: "approved", confirm: true, reason: overLimit ? `total ${money(po.total)} is over the ${money(limit)} approval limit, so approving asks for a confirmation` : `${weekWords()}, so approving asks for a confirmation` };
    }
    case "reject": {
      if (!extra.reason?.trim()) return { ok: false, reason: "Rejecting a purchase order needs a reason the person who made it will see." };
      return { ok: true, to: "draft", confirm: false, reason: "back to a draft so it can be changed and submitted again" };
    }
    case "send":
      return { ok: true, to: "sent", confirm: false, reason: "sent; it is late if nothing has arrived by the expected date" };
    case "receive":
      return extra.allLinesFull
        ? { ok: true, to: "received", confirm: false, reason: "every line is fully received" }
        : { ok: true, to: "partly_received", confirm: false, reason: "some lines are still waiting for the rest" };
    case "close_short": {
      if (!extra.reason?.trim()) return { ok: false, reason: "Closing a purchase order short needs a reason (for example: the supplier discontinued the rest)." };
      return { ok: true, to: "received", confirm: false, reason: "closed short: the rest will not be waited for" };
    }
    case "cancel": {
      if (po.received > 0) {
        return { ok: false, reason: `${po.poNumber} has already received ${po.received} units, so it can't be cancelled. An admin can close it short instead.` };
      }
      if (!extra.reason?.trim()) return { ok: false, reason: "Cancelling a purchase order needs a reason." };
      return { ok: true, to: "cancelled", confirm: true, reason: "nothing has been received, so it can be cancelled" };
    }
  }
}

function pastTense(action: PoAction): string {
  return { submit: "submitted", approve: "approved", reject: "rejected", send: "sent", receive: "received against", cancel: "cancelled", close_short: "closed short" }[action];
}

// ----------------------------------------------------------------- dates

// Late = sent or partly received, and today is past the expected date.
// Computed on read: no job flips a flag (SPEC.md 3.3). Dates are YYYY-MM-DD
// in the company's day, so a plain string comparison is a date comparison.
export function isLate(po: { status: PoStatus; expectedOn: string | null }, today: string): boolean {
  return (po.status === "sent" || po.status === "partly_received") && po.expectedOn !== null && today > po.expectedOn;
}

// Expected = the day it was sent + the supplier's lead time.
export function expectedOn(sentOn: string, leadTimeDays: number): string {
  const d = new Date(`${sentOn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + leadTimeDays);
  return d.toISOString().slice(0, 10);
}

// -------------------------------------------------------------- receiving

export interface ReceiptLine {
  sku: string;
  ordered: number;
  receivedBefore: number;
  receivingNow: number;
}

export interface ReceiptPlan {
  allLinesFull: boolean;
  // Lines where more arrived than was still owed (accepted, with a note).
  overDelivered: { sku: string; extra: number }[];
  notes: string[];
}

// What a delivery does to the PO's lines (SPEC.md 3.4). Over-delivery is
// accepted (the goods are on the shelf) and said out loud.
export function planReceipt(lines: ReceiptLine[]): ReceiptPlan {
  const overDelivered: { sku: string; extra: number }[] = [];
  const notes: string[] = [];
  for (const l of lines) {
    const owed = Math.max(0, l.ordered - l.receivedBefore);
    if (l.receivingNow > owed) {
      overDelivered.push({ sku: l.sku, extra: l.receivingNow - owed });
      notes.push(`${l.sku}: ${l.receivingNow - owed} more than ordered arrived; accepted.`);
    }
  }
  const allLinesFull = lines.every((l) => l.receivedBefore + l.receivingNow >= l.ordered);
  return { allLinesFull, overDelivered, notes };
}
