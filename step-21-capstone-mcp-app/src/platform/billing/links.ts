// Small billing helpers the product's plan tools use. Step 21: these lived in
// the usage meter (usage.ts, the CompanyUsage Durable Object), which is gone:
// Stockroom Inventory checks plan limits by counting rows in the same
// transaction as the change (SPEC.md 7.2, Prompt H), not with a unit meter.
import { env } from "cloudflare:workers";

// The listing profile: "off" for a deployment listed in a directory that
// forbids promoting upgrades (ChatGPT's). Plans still apply; nobody is shown
// an upgrade link.
export const upsellOn = (): boolean => String(env.BILLING_UPSELL) !== "off";

// Our billing page for one company (payment itself happens on Stripe's page).
export function billingPageUrl(orgId: string, plan?: string): string {
  const url = new URL("/billing", env.BETTER_AUTH_URL);
  url.searchParams.set("company", orgId);
  if (plan) url.searchParams.set("plan", plan);
  return url.toString();
}

// Does this request's client say it can open a URL for the user
// (URL-mode elicitation)? If not, the link is given as text.
export function clientCanOpenUrl(ctx: unknown): boolean {
  const envelope = (ctx as { mcpReq?: { envelope?: Record<string, unknown> } })?.mcpReq?.envelope;
  const caps = envelope?.["io.modelcontextprotocol/clientCapabilities"] as { elicitation?: { url?: unknown } } | undefined;
  return caps?.elicitation?.url !== undefined;
}
