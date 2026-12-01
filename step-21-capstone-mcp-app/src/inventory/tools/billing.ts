// The company's plan, and the way to upgrade, from the chat (step 20).
// Registered for ONE caller: `tenant` comes from the verified token.
//
// Neither tool changes a plan. get_my_plan reads it; upgrade_plan only hands
// the person a link to our billing page (as a URL-mode elicitation where the
// client can open one, as text otherwise). The plan changes only when
// Stripe's signed webhook says so (src/platform/billing/billing.ts).
//
// Step 21: no usage figures until Prompt H brings the plan limits (users,
// stocked products, imports a month; SPEC.md 7.2).
import { inputRequired, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { PAID_PLANS, PLANS } from "../../platform/plans";
import { readAccount } from "../../platform/billing/billing";
import { countPeople } from "../../platform/company";
import { forTenant } from "../../platform/db";
import { countImportsThisMonth, countStocked } from "../limits";
import { billingPageUrl, clientCanOpenUrl, upsellOn } from "../../platform/billing/links";
import { logEvent, type TenantContext } from "../../platform/tenant";
import { readOnly, databaseUnavailable, needsRole } from "../../platform/server";
import { widget } from "../widgets";

export function registerBillingTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "get_my_plan",
    {
      title: "Show my plan",
      description:
        "Plan, limits, how many can we add, subscription: shows the company's plan (Free, Inventory or Enterprise), its price, its billing status, and how much of each limit is used: people, stocked products and imports this month. " +
        "Use it when the user asks about their plan, subscription or billing.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        plan: z.enum(["free", "inventory", "enterprise"]),
        plan_name: z.string(),
        price: z.string(),
        status: z.string().describe("Stripe's subscription status (active, past_due, canceled...), or none for a company that never paid."),
        billing_url: z.string().nullable().describe("Our billing page, for the owner; payment happens on Stripe's page, never in the chat."),
        can_manage: z.boolean(),
        usage: z.object({
          users: z.object({ used: z.number(), limit: z.number() }).describe("Members plus pending invitations."),
          stocked_products: z.object({ used: z.number(), limit: z.number() }),
          imports_this_month: z.object({ used: z.number(), limit: z.number() }),
        }),
      }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("plan-usage").uri } },
    },
    async () => {
      try {
        const account = await readAccount(tenant.orgId);
        const terms = PLANS[account.plan];
        const [stocked, imports, people] = await Promise.all([
          forTenant(tenant, "read", (tx) => countStocked(tx)),
          forTenant(tenant, "read", (tx) => countImportsThisMonth(tx)),
          countPeople(tenant.orgId),
        ]);
        const usage = {
          users: { used: people, limit: terms.limits.users },
          stocked_products: { used: stocked, limit: terms.limits.stocked_products },
          imports_this_month: { used: imports, limit: terms.limits.imports_per_month },
        };
        const canManage = tenant.role === "owner";
        const view = {
          plan: account.plan,
          plan_name: terms.name,
          price: terms.price,
          status: account.status,
          // Only where upsells are allowed (the listing profile), and only for
          // the owner, the only one the billing page lets act (SPEC.md 2).
          billing_url: upsellOn() && canManage ? billingPageUrl(tenant.orgId) : null,
          can_manage: canManage,
          usage,
        };
        const text =
          `${view.plan_name} plan (${view.price}): ${usage.users.used} of ${usage.users.limit} people, ${usage.stocked_products.used.toLocaleString("en-US")} of ${usage.stocked_products.limit.toLocaleString("en-US")} stocked products, ${usage.imports_this_month.used} of ${usage.imports_this_month.limit} imports this month` +
          `${account.status === "past_due" ? "; the last payment failed and Stripe is retrying" : ""}.` +
          (view.billing_url ? ` Plans and billing: ${view.billing_url}` : canManage ? "" : " Only the company's owner can change the plan.");
        return { content: [{ type: "text", text }], structuredContent: view };
      } catch (error) {
        return databaseUnavailable("get_my_plan", tenant, error);
      }
    },
  );

  // The listing profile: a deployment listed in a directory that forbids
  // promoting upgrades (ChatGPT's) doesn't have this tool at all.
  if (!upsellOn()) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the company's plan",
      description:
        "Upgrade plan: gives the user the link to upgrade their company's plan (or to manage or cancel a paid plan). Use it when the user asks to upgrade, subscribe or change their plan. " +
        "It changes nothing itself: the user pays on Stripe's page in their browser, and the plan changes once Stripe confirms. Only the company's owner can complete it. Never ask the user for card details.",
      inputSchema: z.object({
        plan: z.enum(PAID_PLANS).default("inventory").describe("Which plan to open: inventory ($79 a month)."),
      }),
      outputSchema: z.object({
        plan: z.enum(PAID_PLANS),
        billing_url: z.string().describe("Our billing page; the user opens it in their browser and pays on Stripe's page."),
        opened: z.boolean().nullable().describe("True if the user opened the page from the client's prompt, false if they declined, null if the link was only given as text."),
      }),
      annotations: readOnly,
    },
    async ({ plan }, ctx) => {
      if (tenant.role !== "owner") return needsRole("owner", "change the company's plan", tenant.role);
      const url = billingPageUrl(tenant.orgId, plan);
      const message = `Upgrade to ${PLANS[plan].name} (${PLANS[plan].price}). The billing page opens in your browser; you pay on Stripe's page, and the plan changes as soon as Stripe confirms.`;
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
