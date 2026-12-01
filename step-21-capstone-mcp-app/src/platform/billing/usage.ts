// Step 20: each company's usage meter, checked on every tool call.
//
// One CompanyUsage Durable Object per company, named "org:<orgId>" from the
// verified token (tenantObjectName(ctx, "company")), never from tool input.
// Every person in the company, from any client, reaches the SAME object, and
// the object takes one call at a time while it reads and writes its storage.
// So twenty calls at once queue up at one desk: they can't all read "199 of
// 200 used" and all slip through, which is the race a KV counter would lose.
//
// What it holds: this month's units and reports, and a copy of the plan
// (read from Neon, the source of truth, at most every PLAN_TTL_MS, and
// dropped as soon as a Stripe webhook changes the plan).
//
// meterTools() is installed in createServer like limitWrites: it wraps every
// tool's handler, so no tool can forget to be counted.
import type { McpServer } from "@modelcontextprotocol/server";
import { inputRequired } from "@modelcontextprotocol/server";
import { DurableObject, env } from "cloudflare:workers";
import { readAccount } from "./billing";
import { FREE_TOOLS, IMPORT_ROWS_PER_UNIT, PLANS, TOOL_UNITS, periodEnd, periodOf, type Plan } from "../plans";
import { logEvent, tenantObjectName, type TenantContext } from "../tenant";

// How long the object trusts its copy of the plan. The webhook also clears
// the copy straight away (forgetPlan); this is the safety net if that call
// ever fails after Neon already changed.
export const PLAN_TTL_MS = 5 * 60 * 1000;

interface State {
  period: string; // "2026-12"
  units: number;
  reports: number;
  plan?: Plan;
  planReadAt?: number;
}

export interface Usage {
  plan: Plan;
  period: string;
  periodEnds: string;
  used: number;
  limit: number;
  reports: number;
  reportLimit: number;
}

export type Charge =
  | { ok: true; usage: Usage }
  | { ok: false; reason: "units" | "reports"; usage: Usage };

const STATE = "state";

export class CompanyUsage extends DurableObject<Env> {
  // The plan, from this object's copy or fresh from Neon.
  private async plan(orgId: string, now: number): Promise<Plan> {
    const state = await this.ctx.storage.get<State>(STATE);
    if (state?.plan && state.planReadAt && now - state.planReadAt < PLAN_TTL_MS) return state.plan;
    const account = await readAccount(orgId);
    // Written back below, in the same storage step as the count.
    return account.plan;
  }

  // Takes `units` (and a report, if `report`) from this month's allowance,
  // or refuses without taking anything.
  async charge(orgId: string, units: number, report: boolean): Promise<Charge> {
    const now = Date.now();
    // The only await that isn't storage: reading the plan. Everything after
    // it is storage only, so the check and the count happen with no other
    // call in between (input gates).
    const plan = await this.plan(orgId, now);
    const state = current(await this.ctx.storage.get<State>(STATE), now);
    const fresh = state.plan === plan && state.planReadAt !== undefined && now - state.planReadAt < PLAN_TTL_MS;
    const next: State = { ...state, plan, planReadAt: fresh ? state.planReadAt : now };
    const limits = PLANS[plan];
    if (next.units + units > limits.unitsPerMonth) {
      await this.ctx.storage.put(STATE, next);
      return { ok: false, reason: "units", usage: view(next, plan) };
    }
    if (report && next.reports + 1 > limits.reportsPerMonth) {
      await this.ctx.storage.put(STATE, next);
      return { ok: false, reason: "reports", usage: view(next, plan) };
    }
    next.units += units;
    if (report) next.reports += 1;
    await this.ctx.storage.put(STATE, next);
    return { ok: true, usage: view(next, plan) };
  }

  // Gives units back: the call failed (we don't charge for errors) or only
  // asked a question (input_required). Only within the same month.
  async refund(period: string, units: number, report: boolean): Promise<void> {
    const state = await this.ctx.storage.get<State>(STATE);
    if (!state || state.period !== period) return;
    await this.ctx.storage.put(STATE, {
      ...state,
      units: Math.max(0, state.units - units),
      reports: Math.max(0, state.reports - (report ? 1 : 0)),
    });
  }

  async usage(orgId: string): Promise<Usage> {
    const now = Date.now();
    const plan = await this.plan(orgId, now);
    return view(current(await this.ctx.storage.get<State>(STATE), now), plan);
  }

  // Background work's run-time check (a queued import, a report that runs
  // for days): is the company still within what its plan includes NOW? A
  // company that cancelled Pro is back on Free, and if it has already used
  // more than Free includes this month, queued work stops instead of
  // finishing on a plan it no longer has. Counts nothing.
  async withinPlan(orgId: string): Promise<{ ok: boolean; usage: Usage }> {
    const usage = await this.usage(orgId);
    return { ok: usage.used <= usage.limit && usage.reports <= usage.reportLimit, usage };
  }

  // The Stripe webhook changed the plan in Neon: read it again next time.
  async forgetPlan(): Promise<void> {
    const state = await this.ctx.storage.get<State>(STATE);
    if (state) await this.ctx.storage.put(STATE, { ...state, plan: undefined, planReadAt: undefined });
  }
}

// A new month starts from zero (the plan copy is kept).
function current(state: State | undefined, now: number): State {
  const period = periodOf(new Date(now));
  if (!state || state.period !== period) return { period, units: 0, reports: 0, plan: state?.plan, planReadAt: state?.planReadAt };
  return state;
}

function view(state: State, plan: Plan): Usage {
  const limits = PLANS[plan];
  return {
    plan,
    period: state.period,
    periodEnds: periodEnd(state.period).toISOString(),
    used: state.units,
    limit: limits.unitsPerMonth,
    reports: state.reports,
    reportLimit: limits.reportsPerMonth,
  };
}

// The only way to reach a company's meter: from the verified tenant.
export function companyUsage(ctx: Pick<TenantContext, "orgId">): DurableObjectStub<CompanyUsage> {
  return env.COMPANY_USAGE.getByName(tenantObjectName({ orgId: ctx.orgId, userId: "-" }, "company"));
}

// For the billing page, which knows only a company ID it has checked the
// person belongs to.
export function usageOf(orgId: string): Promise<Usage> {
  return companyUsage({ orgId }).usage(orgId);
}

// ---- the gate on every tool call ----------------------------------------------

// What a call costs. Arguments matter for one tool only (imports by size).
export function unitsFor(tool: string, args: unknown): number {
  if (FREE_TOOLS.has(tool)) return 0;
  if (tool === "bulk_import_orders") {
    const csv = (args as { csv?: unknown } | undefined)?.csv;
    const rows = typeof csv === "string" ? Math.max(0, csv.split("\n").filter((l) => l.trim() !== "").length - 1) : 0;
    return Math.max(1, Math.ceil(rows / IMPORT_ROWS_PER_UNIT));
  }
  return TOOL_UNITS[tool] ?? 1;
}

const upsellOn = () => String(env.BILLING_UPSELL) !== "off";

export function billingPageUrl(orgId: string, plan?: string): string {
  const url = new URL("/billing", env.BETTER_AUTH_URL);
  url.searchParams.set("company", orgId);
  if (plan) url.searchParams.set("plan", plan);
  return url.toString();
}

// The plan to suggest when a company runs out.
function nextPlan(plan: Plan): "pro" | "team" | null {
  return plan === "free" ? "pro" : plan === "pro" ? "team" : null;
}

// The text a person sees when the month's allowance is used up. A normal,
// recoverable tool error (book lesson 17.9: not an HTTP 403), so the model
// reads it and passes it on.
export function limitMessage(tenant: Pick<TenantContext, "orgId" | "role">, charge: Extract<Charge, { ok: false }>, units: number): string {
  const u = charge.usage;
  const name = PLANS[u.plan].name;
  const resets = new Date(u.periodEnds).toISOString().slice(0, 10);
  const what =
    charge.reason === "reports"
      ? `This company has used all ${u.reportLimit} year-end report${u.reportLimit === 1 ? "" : "s"} its ${name} plan includes this month.`
      : `This company has used ${u.used} of the ${u.limit} units its ${name} plan includes this month; this call needs ${units}.`;
  const next = nextPlan(u.plan);
  let how: string;
  if (!next) how = "Contact Stockroom support to raise the limit.";
  else if (!upsellOn()) how = `This needs the ${PLANS[next].name} plan or a new month. An admin can change the company's plan in Stockroom's account settings.`;
  else if (tenant.role === "admin") how = `To continue now, upgrade to ${PLANS[next].name} (${PLANS[next].unitsPerMonth.toLocaleString("en-US")} units a month) at ${billingPageUrl(tenant.orgId, next)} (payment happens on Stripe's page, outside the chat).`;
  else how = `Only an admin of this company can upgrade it to ${PLANS[next].name}; ask one to do it at ${billingPageUrl(tenant.orgId, next)}.`;
  return `Usage limit reached. Nothing was done. ${what} The allowance starts again on ${resets}. ${how}`;
}

// Does this request's client say it can open a URL for the user?
export function clientCanOpenUrl(ctx: unknown): boolean {
  const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } })?.mcpReq?.envelope;
  const caps = envelope?.["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: { url?: unknown } } | undefined;
  return caps?.elicitation?.url !== undefined;
}

type Result = { content?: { type: string; text?: string }[]; isError?: boolean; resultType?: string; _meta?: Record<string, unknown> };

// A tool that did nothing chargeable on a successful answer (for example
// start_sales_report finding the same report already open) marks its
// result with this, and the meter gives the units back.
export const NO_CHARGE = "stockroom/no_charge";

// What this call was charged, for the tool itself (start_sales_report asks
// for confirmation when one call takes a big share of the month). Keyed by
// the request's context object, so it lives exactly as long as the call.
const charged = new WeakMap<object, { units: number; usage: Usage }>();
export function chargeOf(ctx: object): { units: number; usage: Usage } | undefined {
  return charged.get(ctx);
}

export function meterTools(server: McpServer, tenant: TenantContext): void {
  const register = server.registerTool.bind(server);
  const wrapped = (name: string, config: unknown, handler: (...args: never[]) => unknown) => {
    const metered = async (...args: never[]) => {
      const units = unitsFor(name, args[0]);
      if (units === 0) return handler(...args);
      const report = name === "start_sales_report";
      let charge: Charge;
      try {
        charge = await companyUsage(tenant).charge(tenant.orgId, units, report);
      } catch (error) {
        // Fail closed, like the write limit: if usage can't be counted, the
        // call doesn't run (and costs nothing).
        logEvent(tenant, "usage_meter_failed", { tool: name, kind: error instanceof Error ? error.name : "unknown" });
        return { content: [{ type: "text", text: "This call could not be checked against your company's plan just now. Nothing was done. Try again in a moment." }], isError: true };
      }
      if (!charge.ok) {
        logEvent(tenant, "usage_limited", { tool: name, reason: charge.reason, plan: charge.usage.plan, used: charge.usage.used });
        const text = limitMessage(tenant, charge, units);
        const next = nextPlan(charge.usage.plan);
        // README prompt 4: where the client can open a link for the user,
        // an admin gets a URL-mode elicitation to our billing page (never a
        // form with card fields). When the client calls again, the meter is
        // asked again: only a plan Stripe's webhook has already changed lets
        // the call through.
        // Asked once: a retry after the link (the plan not changed yet) gets
        // the plain message, so the person is never asked in a loop.
        const alreadyAsked = (args[1] as { mcpReq?: { inputResponses?: Record<string, unknown> } })?.mcpReq?.inputResponses?.upgrade !== undefined;
        if (next && upsellOn() && tenant.role === "admin" && !alreadyAsked && clientCanOpenUrl(args[1])) {
          return inputRequired({
            inputRequests: { upgrade: inputRequired.elicitUrl({ message: text, url: billingPageUrl(tenant.orgId, next) }) },
          });
        }
        return { content: [{ type: "text", text }], isError: true };
      }
      const period = charge.usage.period;
      if (args[1]) charged.set(args[1] as object, { units, usage: charge.usage });
      let result: Result;
      try {
        result = (await handler(...args)) as Result;
      } catch (error) {
        await companyUsage(tenant).refund(period, units, report).catch(() => {});
        throw error;
      }
      // We charge for answers, not for errors or questions: a call that
      // failed, or that only asked the user to confirm, gets its units back.
      if (result?.isError === true || result?.resultType === "input_required" || result?._meta?.[NO_CHARGE] === true) {
        await companyUsage(tenant).refund(period, units, report).catch(() => {});
      }
      return result;
    };
    return register(name, config as never, metered as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;
}

// The words background work records when it stops for this reason.
export function overPlanReason(usage: Usage): string {
  return (
    `the company is now on the ${PLANS[usage.plan].name} plan, which includes ${usage.limit.toLocaleString("en-US")} units and ${usage.reportLimit} year-end report${usage.reportLimit === 1 ? "" : "s"} a month, ` +
    `and it has already used ${usage.used.toLocaleString("en-US")} units and ${usage.reports} report${usage.reports === 1 ? "" : "s"} this month`
  );
}
