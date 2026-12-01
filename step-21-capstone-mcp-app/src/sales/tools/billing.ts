// Step 20: the company's plan and usage, and the way to upgrade, from the
// chat. Registered for ONE caller: `tenant` comes from the verified token.
//
// Neither tool changes a plan. get_my_plan reads it; upgrade_plan only hands
// the person a link to our billing page (as a URL-mode elicitation where the
// client can open one, as text otherwise). The plan changes only when
// Stripe's signed webhook says so (src/platform/billing/billing.ts).
import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { PAID_PLANS, PLANS } from "../../platform/plans";
import { billingPageUrl, clientCanOpenUrl, companyUsage, type Usage } from "../../platform/billing/usage";
import { logEvent, type TenantContext } from "../../platform/tenant";
import { widget } from "../widgets";
import { readOnly } from "../../platform/server";

const upsellOn = () => String(env.BILLING_UPSELL) !== "off";

export function planView(tenant: TenantContext, u: Usage) {
  const limits = PLANS[u.plan];
  const canManage = tenant.role === "admin";
  return {
    plan: u.plan,
    plan_name: limits.name,
    price: limits.price,
    period: u.period,
    resets_on: u.periodEnds.slice(0, 10),
    units_used: u.used,
    units_limit: u.limit,
    reports_used: u.reports,
    reports_limit: u.reportLimit,
    // Only where upsells are allowed (the listing profile), and only for an
    // admin, who is the only one the billing page lets act.
    billing_url: upsellOn() && canManage ? billingPageUrl(tenant.orgId) : null,
    can_manage: canManage,
  };
}

export function registerBillingTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_my_plan",
    {
      title: "Show my plan and usage",
      description:
        "Plan and usage: shows the user's company plan (Free, Pro, Team or Enterprise), how many units and year-end reports it has used this month and of how many, and when the allowance starts again. " +
        "Use it when the user asks about their plan, subscription, limits, usage, quota or billing, or after a usage limit was reached. Free to call: it uses no units. " +
        "Every other call uses units (most 1, searches 2, a year-end report 20, imports 1 per 50 rows); calls that fail use none.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        plan: z.enum(["free", "pro", "team", "enterprise"]),
        plan_name: z.string(),
        price: z.string(),
        period: z.string().describe("The calendar month, UTC, as YYYY-MM."),
        resets_on: z.string(),
        units_used: z.number().int(),
        units_limit: z.number().int(),
        reports_used: z.number().int(),
        reports_limit: z.number().int(),
        billing_url: z.string().nullable().describe("Our billing page, for admins; payment happens on Stripe's page, never in the chat."),
        can_manage: z.boolean(),
      }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("plan-usage").uri } },
    },
    async () => {
      const usage = await companyUsage(tenant).usage(tenant.orgId);
      const view = planView(tenant, usage);
      const text =
        `${view.plan_name} plan (${view.price}). This month (${view.period}): ${view.units_used.toLocaleString("en-US")} of ${view.units_limit.toLocaleString("en-US")} units, ` +
        `${view.reports_used} of ${view.reports_limit} year-end reports. Starts again on ${view.resets_on}.` +
        (view.billing_url ? ` Plans and billing: ${view.billing_url}` : view.can_manage ? "" : " Only a company admin can change the plan.");
      return { content: [{ type: "text", text }], structuredContent: view };
    },
  );

  // The listing profile (DISCUSSION.md): a deployment listed in a directory
  // that forbids promoting upgrades (ChatGPT's) doesn't have this tool at all.
  if (!upsellOn()) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the company's plan",
      description:
        "Upgrade plan: gives the user the link to upgrade their company to Pro or Team (or to manage or cancel a paid plan). Use it when the user asks to upgrade, buy more units, subscribe or change their plan. " +
        "It changes nothing itself: the user pays on Stripe's page in their browser, and the plan changes once Stripe confirms. Only a company admin can complete it. Never ask the user for card details.",
      inputSchema: z.object({
        plan: z.enum(PAID_PLANS).default("pro").describe("Which plan to open: pro (3,000 units a month) or team (15,000). Default pro."),
      }),
      outputSchema: z.object({
        plan: z.enum(PAID_PLANS),
        billing_url: z.string().describe("Our billing page; the user opens it in their browser and pays on Stripe's page."),
        opened: z.boolean().nullable().describe("True if the user opened the page from the client's prompt, false if they declined, null if the link was only given as text."),
      }),
      annotations: readOnly,
    },
    async ({ plan }, ctx) => {
      if (tenant.role !== "admin") {
        return {
          content: [{ type: "text", text: "Only an admin of this company can change its plan. Ask an admin; they can use upgrade_plan or the billing page." }],
          isError: true,
        };
      }
      const url = billingPageUrl(tenant.orgId, plan);
      const message = `Upgrade to ${PLANS[plan].name} (${PLANS[plan].price}, ${PLANS[plan].unitsPerMonth.toLocaleString("en-US")} units a month). The billing page opens in your browser; you pay on Stripe's page, and the plan changes as soon as Stripe confirms.`;
      // Round 2 (the client calls again after the person opened, declined
      // or dismissed the link): we can't know whether they paid yet, so say
      // what to do next rather than asking again.
      const answer = ctx.mcpReq.inputResponses?.upgrade as { action?: string } | undefined;
      if (answer) {
        logEvent(tenant, "upgrade_link_answered", { plan, action: answer.action ?? "unknown" });
        return {
          content: [{ type: "text", text: answer.action === "accept" ? "The billing page was opened. Once the payment goes through on Stripe's page, the new plan applies; get_my_plan shows it." : "The user didn't open the billing page. Nothing changed." }],
          structuredContent: { plan, billing_url: url, opened: answer.action === "accept" },
        };
      }
      if (clientCanOpenUrl(ctx)) {
        logEvent(tenant, "upgrade_link_offered", { plan, via: "url_elicitation" });
        return inputRequired({ inputRequests: { upgrade: inputRequired.elicitUrl({ message, url }) } });
      }
      logEvent(tenant, "upgrade_link_offered", { plan, via: "text" });
      return { content: [{ type: "text", text: `${message} Give the user this link to open: ${url}` }], structuredContent: { plan, billing_url: url, opened: null } };
    },
  );
}
