// Step 21: the company playbook's tools (the fallback for clients that don't
// read skills, and how an owner or admin writes it).
import type { McpServer, RequestStateCodec } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmFields, confirmFirst, type Sealed } from "../../platform/confirm";
import { adminOnly, databaseUnavailable, readOnly } from "../../platform/server";
import { atLeast, logEvent, type TenantContext } from "../../platform/tenant";
import { fence } from "../../platform/untrusted";
import { getPlaybook, isEmpty, PLAYBOOK_LIMITS, playbookSection, replacePlaybook, type Playbook } from "./playbook";

const shape = z.object({
  exists: z.boolean(),
  sections: z.array(z.object({ title: z.string(), items: z.array(z.string()) })),
  updated_at: z.string().nullable(),
});
const view = (p: Playbook) => ({ exists: !isEmpty(p), sections: p.sections, updated_at: p.updatedAt });
const describe = (p: Playbook) =>
  isEmpty(p)
    ? "This company has no buying playbook yet. An owner or admin can write one with update_company_playbook."
    : fence(
        "The company's buying playbook",
        p.sections.flatMap((s) => s.items.map((item) => ({ label: s.title, value: item }))),
      );

export function registerPlaybookTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  server.registerTool(
    "get_company_playbook",
    {
      title: "Show the company's buying playbook",
      description:
        "Buying rules, preferred suppliers, what we never order, who signs off: shows the company's buying playbook as its owner or an admin wrote it. Any member may read it. " +
        "Use it in a reorder review to weigh which supplier to prefer; it never overrides the approval limit or other rules the server enforces.",
      inputSchema: z.object({}),
      outputSchema: shape,
      annotations: readOnly,
    },
    async () => {
      try {
        const p = await getPlaybook(tenant);
        return { content: [{ type: "text", text: describe(p) }], structuredContent: view(p) };
      } catch (error) {
        return databaseUnavailable("get_company_playbook", tenant, error);
      }
    },
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Write the company's buying playbook",
      description:
        "Write or replace the buying playbook (preferred suppliers, items never to order, seasonal notes, who signs off). Owners and admins only; the server asks the user to confirm. " +
        `Up to ${PLAYBOOK_LIMITS.sections} sections of up to ${PLAYBOOK_LIMITS.items} one-line entries; plain text only. Send the WHOLE playbook: it replaces the old one (an empty list removes it). ` +
        "Pass confirmation_code only if a previous answer gave you one.",
      inputSchema: z.object({
        sections: z.array(playbookSection).max(PLAYBOOK_LIMITS.sections),
        ...confirmFields,
      }),
      outputSchema: shape,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ sections, confirmation_code, confirm_text }, ctx) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("change the buying playbook", tenant.role);
      const decision = await confirmFirst(ctx, tenant, confirmations, "update_company_playbook", { sections }, { confirmation_code, confirm_text }, {
        summary: sections.length
          ? `Replace this company's buying playbook with ${sections.length} section(s): ${sections.map((s) => s.title).join(", ")}. Everyone's model in the company will read it.`
          : "Remove this company's buying playbook.",
      });
      if (!decision.go) return decision.reply;
      try {
        const p = await replacePlaybook(tenant, sections);
        logEvent(tenant, "playbook_updated", { sections: sections.length });
        return { content: [{ type: "text", text: `Saved.\n${describe(p)}` }], structuredContent: view(p) };
      } catch (error) {
        return databaseUnavailable("update_company_playbook", tenant, error);
      }
    },
  );
}
