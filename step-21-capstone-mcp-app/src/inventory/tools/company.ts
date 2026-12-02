// The company's people and settings: platform tools that Stockroom
// Inventory offers (SPEC.md section 5, "Platform"). The logic lives in
// src/platform/ (company.ts, settings.ts); registering them is the product's
// choice, so the product decides which ones its users get.
// Registered for ONE caller: `tenant` comes from the verified token (src/platform/tenant.ts).
import type { McpServer, RequestStateCodec } from "@modelcontextprotocol/server";
import { z } from "zod";
import { env } from "cloudflare:workers";
import { countPeople, inviteMember, listCompanyMembers, MEMBER_LIST_LIMIT, removeMember } from "../../platform/company";
import { forTenant } from "../../platform/db";
import { lockPlan, withinLimit } from "../../platform/billing/limits";
import { updateSettings, type CompanySettings } from "../../platform/settings";
import { confirmFirst, confirmFields, type Sealed } from "../../platform/confirm";
import { readOnly, databaseUnavailable, adminOnly, needsRole } from "../../platform/server";
import { fence } from "../../platform/untrusted";
import { AUDIT_PAGE_MAX, listAudit } from "../../platform/audit";
import { emailsFor } from "../stock/history";
import { atLeast, logEvent, type TenantContext } from "../../platform/tenant";

export function registerCompanyTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  // Admin only. The role comes from the member table on this very request
  // (src/platform/tenant.ts), so a demoted admin loses this tool on their next call.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's company (the one they connected with), with each person's name, email, role (owner, admin or member) and when they joined. " +
        `Only company admins may use it; for anyone else it returns a permission error. Shows at most ${MEMBER_LIST_LIMIT} people.`,
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            name: z.string().describe("The person's name."),
            email: z.string().describe("The person's email address."),
            role: z.string().describe("Their role in the company: owner, admin or member."),
            joinedAt: z.string().describe("When they joined the company, in ISO 8601 (UTC)."),
          }),
        ),
      }),
      annotations: readOnly,
    },
    async () => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("list members", tenant.role);
      let members: Awaited<ReturnType<typeof listCompanyMembers>>;
      try {
        members = await listCompanyMembers(tenant.orgId);
      } catch (error) {
        logEvent(tenant, "company_directory_failed", { tool: "list_company_members", kind: (error as Error)?.name });
        return {
          content: [{ type: "text", text: "The company directory is unavailable right now. Try again in a moment." }],
          isError: true,
        };
      }
      // Step 16: each person chose their own display name, so names are quoted
      // as data in a fence (src/platform/untrusted.ts); emails and roles are ours.
      const lines = members.map((m) => `- ${m.email}: ${m.role}`);
      const names = fence("Display names, as each person typed them", members.map((m) => ({ label: m.email, value: m.name })));
      return {
        content: [{ type: "text", text: `${members.length} member(s) in your company:\n${lines.join("\n")}\n${names}` }],
        structuredContent: { members },
      };
    },
  );

  const settingsShape = z.object({
    currency: z.string().describe("ISO 4217 currency code, such as USD."),
    fiscalYearStartMonth: z.number().describe("The month the financial year starts, 1 (January) to 12."),
    approvalLimit: z.number().describe("A purchase order whose total is above this needs an admin's approval before it can be sent."),
    adjustLimitValue: z.number().describe("A stock adjustment worth more than this needs an admin."),
    adjustLimitPct: z.number().describe("... or one larger than this percentage of the stock on hand (with adjustLimitUnits as the floor)."),
    adjustLimitUnits: z.number().describe("... or one larger than this many units, whichever of the two is bigger."),
    isDefault: z.boolean().describe("True if the company never saved settings and these are the defaults."),
    updatedAt: z.string().nullable().describe("When they were last changed, ISO 8601 UTC; null for defaults."),
  });
  const describeSettings = (s: CompanySettings) =>
    `Currency ${s.currency}; financial year starts in month ${s.fiscalYearStartMonth}; purchase orders above ${s.approvalLimit} need an admin's approval; ` +
    `stock adjustments need an admin above ${s.adjustLimitValue} in value or above the larger of ${s.adjustLimitPct}% of stock on hand and ${s.adjustLimitUnits} units` +
    `${s.isDefault ? " (defaults: never changed)" : ` (last changed ${s.updatedAt})`}.`;

  server.registerTool(
    "update_company_settings",
    {
      title: "Change company settings",
      description:
        "Company settings: changes the approval limit for purchase orders, the limits on stock adjustments staff may make alone, the currency or the first month of the financial year. " +
        "Only the company's owner may change them; anyone else gets a permission error. Give only the fields to change. " +
        "The server asks the user for a yes before saving; pass confirmation_code only if a previous answer gave you one. Returns all the settings after the change.",
      inputSchema: z.object({
        currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a three-letter ISO 4217 code, such as USD.").optional().describe("New currency code, such as USD."),
        fiscal_year_start_month: z.number().int().min(1).max(12).optional().describe("New first month of the financial year, 1 to 12."),
        approval_limit: z.number().min(0).max(1e9).optional().describe("Purchase orders above this total need an admin's approval. Default 2500."),
        adjust_limit_value: z.number().min(0).max(1e9).optional().describe("Adjustments worth more than this need an admin. Default 500."),
        adjust_limit_pct: z.number().int().min(0).max(100).optional().describe("Adjustments above this % of stock on hand need an admin. Default 20."),
        adjust_limit_units: z.number().int().min(0).max(1_000_000).optional().describe("The unit floor for the % rule. Default 5."),
        ...confirmFields,
      }),
      outputSchema: settingsShape,
      // It overwrites the old values, but setting the same values twice
      // changes nothing more, so it is idempotent.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation_code, confirm_text, ...change }, ctx) => {
      if (tenant.role !== "owner") return needsRole("owner", "change company settings", tenant.role);
      const given = Object.entries(change).filter(([, v]) => v !== undefined);
      if (!given.length) {
        return {
          content: [{ type: "text", text: "Nothing to change: give at least one of approval_limit, adjust_limit_value, adjust_limit_pct, adjust_limit_units, currency or fiscal_year_start_month." }],
          isError: true,
        };
      }
      const decision = await confirmFirst(ctx, tenant, confirmations, "update_company_settings", change, { confirmation_code, confirm_text }, {
        summary: `Change this company's settings: ${given.map(([k, v]) => `${k} to ${v}`).join("; ")}. It applies to everyone in the company.`,
      });
      if (!decision.go) return decision.reply;
      try {
        const settings = await updateSettings(tenant, change);
        logEvent(tenant, "company_settings_updated", { fields: given.map(([k]) => k) });
        return { content: [{ type: "text", text: `Saved. ${describeSettings(settings)}` }], structuredContent: { ...settings } };
      } catch (error) {
        return databaseUnavailable("update_company_settings", tenant, error);
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite someone to the company",
      description:
        "Admins only. Creates an invitation for one person to join the user's company as a member or an admin, and returns a link to send them. " +
        "Stockroom does not email it: the admin shares the link. The person opens it, signs in or creates an account with exactly that email, and accepts. " +
        "The link works for 48 hours; inviting the same email again replaces the old link. Default role: member.",
      inputSchema: z.object({
        email: z.string().trim().toLowerCase().email().max(254).describe("The email address of the person to invite."),
        role: z.enum(["member", "admin"]).default("member").describe("Their role once they join: member (default) or admin."),
      }),
      outputSchema: z.object({
        email: z.string(),
        role: z.enum(["member", "admin"]),
        acceptUrl: z.string().describe("The link to send to the person."),
        expiresAt: z.string().describe("When the link stops working, ISO 8601 UTC."),
        replacedPending: z.boolean().describe("True if an earlier invitation for this email was cancelled."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("invite people", tenant.role);
      // The invitation lives in D1, the seat lock in Neon: if Neon fails to
      // commit after the invitation was written, the invitation is cancelled
      // again, so "nothing was changed" stays true (Codex round 2).
      let createdId: string | null = null;
      try {
        // The plan's people limit (SPEC.md 7.2), counted with the company's
        // billing row locked, so two invitations at once can't both take the
        // last seat. Re-inviting someone already invited takes no new seat.
        const result = await forTenant(tenant, "write", async (tx) => {
          const plan = await lockPlan(tx);
          const already = await env.DB.prepare(`SELECT 1 FROM "invitation" WHERE "organizationId" = ? AND lower("email") = ? AND "status" = 'pending' AND "expiresAt" > ?`)
            .bind(tenant.orgId, email.trim().toLowerCase(), new Date().toISOString())
            .first();
          const fits = withinLimit(plan, "users", await countPeople(tenant.orgId), already ? 0 : 1, tenant.orgId);
          if (!fits.ok) return { ok: false as const, message: fits.reason };
          const made = await inviteMember(tenant, email, role);
          if (made.ok) createdId = new URL(made.acceptUrl).searchParams.get("id");
          return made;
        });
        if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
        logEvent(tenant, "member_invited", { role });
        const { ok: _ok, ...invite } = result;
        return {
          content: [
            {
              type: "text",
              text: `Invitation for ${invite.email} as ${invite.role} created${invite.replacedPending ? " (the earlier link no longer works)" : ""}. Send them this link; it works until ${invite.expiresAt}:\n${invite.acceptUrl}`,
            },
          ],
          structuredContent: invite,
        };
      } catch (error) {
        if (createdId) await env.DB.prepare(`UPDATE "invitation" SET "status" = 'canceled' WHERE "id" = ? AND "organizationId" = ?`).bind(createdId, tenant.orgId).run().catch(() => undefined);
        logEvent(tenant, "company_directory_failed", { tool: "invite_member", kind: (error as Error)?.name });
        return { content: [{ type: "text", text: "The invitation could not be created just now. Nothing was changed. Try again in a moment." }], isError: true };
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove someone from the company",
      description:
        "Admins only. Removes one person from the user's company, by their email. They lose access to the company's data on their very next request, even if their AI app is still connected. " +
        "It cannot remove the company's only admin. The server asks the user to type the email before removing (step 16); pass confirmation_code and confirm_text only if a previous answer asked for them. This cannot be undone except by inviting the person again.",
      inputSchema: z.object({
        email: z.string().trim().toLowerCase().email().max(254).describe("The email address of the member to remove."),
        ...confirmFields,
      }),
      outputSchema: z.object({ email: z.string(), name: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email, confirmation_code, confirm_text }, ctx) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("remove people", tenant.role);
      // The email only, never the person's display name: anyone can choose
      // that name, so it has no place in a question about removing them.
      const decision = await confirmFirst(ctx, tenant, confirmations, "remove_member", { email }, { confirmation_code, confirm_text }, {
        summary: `Remove ${email} from this company. They lose access on their next request, and only a new invitation brings them back.`,
        typed: email,
      });
      if (!decision.go) return decision.reply;
      try {
        const result = await removeMember(tenant, email);
        if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
        logEvent(tenant, "member_removed", {});
        return {
          content: [{ type: "text", text: `Removed ${result.name} <${result.email}> from this company. Their next request will be refused.` }],
          structuredContent: { email: result.email, name: result.name },
        };
      } catch (error) {
        logEvent(tenant, "company_directory_failed", { tool: "remove_member", kind: (error as Error)?.name });
        return { content: [{ type: "text", text: "The member could not be removed just now. Nothing was changed. Try again in a moment." }], isError: true };
      }
    },
  );

  // Step 21: the audit log, for an owner or admin ("who changed the approval
  // limit?"). Read-only, and itself audited (admin tools are).
  server.registerTool(
    "list_audit_log",
    {
      title: "Show the audit log",
      description:
        "Who did what, audit log, who changed the settings, who removed someone: shows the company's audit log, newest first: every change, admin action and refusal, " +
        `with the time (UTC), the person's email, the tool, the outcome and which arguments were given (names only, never values). Owners and admins only; at most ${AUDIT_PAGE_MAX} rows. ` +
        "For who changed a product's stock, stock_history is the better tool.",
      inputSchema: z.object({
        tool: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/, "A tool name, such as remove_member.").optional().describe("Only this tool."),
        outcome: z.enum(["ok", "error", "forbidden", "rate_limited", "confirmation_asked", "confirmation_refused"]).optional(),
        limit: z.number().int().min(1).max(AUDIT_PAGE_MAX).default(20),
      }),
      outputSchema: z.object({
        entries: z.array(
          z.object({ at: z.string(), who: z.string(), client: z.string().nullable(), tool: z.string(), outcome: z.string(), arguments: z.array(z.string()), request_id: z.string() }),
        ),
      }),
      annotations: readOnly,
    },
    async ({ tool, outcome, limit }) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("read the audit log", tenant.role);
      try {
        const rows = await listAudit(tenant, { tool, outcome, limit });
        const who = await emailsFor(rows.map((r) => r.user_id));
        const entries = rows.map((r) => ({ at: r.at, who: who.get(r.user_id) ?? r.user_id, client: r.client_id, tool: r.tool, outcome: r.outcome, arguments: r.arg_names, request_id: r.request_id }));
        const text = entries.length
          ? entries.map((e) => `- ${e.at} ${e.who}: ${e.tool} -> ${e.outcome}${e.arguments.length ? ` (${e.arguments.join(", ")})` : ""}`).join("\n")
          : "No audit entries match.";
        return { content: [{ type: "text", text }], structuredContent: { entries } };
      } catch (error) {
        return databaseUnavailable("list_audit_log", tenant, error);
      }
    },
  );
}
