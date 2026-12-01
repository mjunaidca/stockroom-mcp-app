// Step 11: the draft order in the user's own Durable Object.
// Registered for ONE caller: `tenant` comes from the verified token (src/platform/tenant.ts).
import { logEvent, type TenantContext } from "../../platform/tenant";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { catalogEntries, createOrder, findCustomer } from "../orders";
import { DRAFT_MAX_LINES, DRAFT_MAX_QUANTITY, userState, type Draft, type DraftChange } from "../user-state";
import { publishEvents } from "../webhooks";
import { readOnly, addsRecord, databaseUnavailable } from "../../platform/server";
import { confirmFirst, confirmFields, type Sealed } from "../../platform/confirm";
import type { RequestStateCodec } from "@modelcontextprotocol/server";

export function registerDraftTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  // Step 11: the draft order, built over several messages (or chats, or
  // clients) and kept in the user's own UserState Durable Object
  // (src/sales/user-state.ts). Separate from prepare_order's form on purpose
  // (Muhammad's pick, DISCUSSION.md): the form is "one screen, now", the
  // draft is "several messages, saved".
  const draftLine = z.object({ sku: z.string(), name: z.string(), quantity: z.number() });
  const draftShape = {
    customer: z.object({ email: z.string(), name: z.string(), city: z.string() }).nullable(),
    lines: z.array(draftLine),
    updated_at: z.string().nullable().describe("Last change, UTC; null if there is no draft."),
  };
  const draftOut = (draft: Draft | null) => ({
    customer: draft?.customer ?? null,
    lines: draft?.lines ?? [],
    updated_at: draft ? new Date(draft.updatedAt).toISOString() : null,
  });
  const draftText = (draft: Draft | null) =>
    !draft
      ? "Your draft is empty."
      : `Draft for ${draft.customer ? `${draft.customer.name} (${draft.customer.email})` : "no customer yet"}, ${draft.lines.length} line(s):\n` +
        (draft.lines.length ? draft.lines.map((l) => `- ${l.quantity} x ${l.name} (${l.sku})`).join("\n") : "- (no lines yet)");
  // The Durable Object can fail too (a deploy restarting it, a network blip).
  // Same idea as databaseUnavailable: a plain next step, the cause in our logs.
  const draftUnavailable = (tool: string, error: unknown) => {
    logEvent(tenant, "user_state_failed", { tool, kind: error instanceof Error ? error.name : "unknown" });
    return { content: [{ type: "text" as const, text: "Your draft could not be reached just now. Nothing was changed. Try the same call again in a moment." }], isError: true };
  };
  const sku = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, "A SKU is letters, digits and dashes, such as OIL-CAN-5.");

  server.registerTool(
    "add_to_order_draft",
    {
      title: "Add to my order draft",
      description:
        "Builds the user's saved order draft, which is kept across messages and chats until submitted or cleared: sets the customer and adds or changes lines. " +
        "Use it when the user builds an order step by step ('start an order for Khyber Traders', 'add 10 OIL-CAN-5', 'make that 5'). " +
        "If a customer or SKU isn't in the company, nothing changes and the reply says which. Records nothing: submit_order_draft does.",
      inputSchema: z
        .object({
          customer: z.string().trim().min(2).max(120).optional().describe("Customer email or part of the name."),
          items: z
            .array(z.object({ sku: sku.describe("The product's SKU."), quantity: z.number().int().min(0).max(DRAFT_MAX_QUANTITY).describe("Units; with mode set, 0 removes the line.") }))
            .max(DRAFT_MAX_LINES)
            .optional()
            .describe("Lines to add or set."),
          mode: z.enum(["add", "set"]).default("add").describe("add: adds to the line's quantity; set: replaces it."),
        })
        .refine((input) => input.customer !== undefined || (input.items?.length ?? 0) > 0, "Pass a customer, items, or both."),
      outputSchema: z.object(draftShape),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer, items, mode }) => {
      try {
        const change: DraftChange = {};
        if (customer !== undefined) {
          const match = await findCustomer(tenant, customer);
          if (!match.ok) return { content: [{ type: "text", text: `${match.message} The draft was not changed.` }], isError: true };
          change.customer = match.customer;
        }
        if (items?.length) {
          if (mode === "add" && items.some((i) => i.quantity === 0)) {
            return { content: [{ type: "text", text: "A quantity of 0 only makes sense with mode 'set' (it removes the line). The draft was not changed." }], isError: true };
          }
          // The same SKU twice in one call becomes one line.
          const wanted = new Map<string, number>();
          for (const i of items) wanted.set(i.sku, mode === "add" ? (wanted.get(i.sku) ?? 0) + i.quantity : i.quantity);
          const catalog = await catalogEntries(tenant, [...wanted.keys()]);
          const unknown = [...wanted.keys()].filter((s) => !catalog.has(s));
          if (unknown.length) {
            return { content: [{ type: "text", text: `Not in your company's catalog: ${unknown.join(", ")}. The draft was not changed. Ask the user to check the SKU; find_products searches by description.` }], isError: true };
          }
          change.lines = [...wanted].map(([s, quantity]) => ({ sku: s, name: catalog.get(s)!.name, quantity, mode }));
        }
        let result;
        try {
          result = await userState(tenant).changeDraft(change);
        } catch (error) {
          return draftUnavailable("add_to_order_draft", error);
        }
        if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
        return { content: [{ type: "text", text: `Saved. ${draftText(result.draft)}\nNothing is recorded until submit_order_draft.` }], structuredContent: draftOut(result.draft) };
      } catch (error) {
        return databaseUnavailable("add_to_order_draft", tenant, error);
      }
    },
  );

  server.registerTool(
    "view_order_draft",
    {
      title: "Show my order draft",
      description:
        "Shows the user's saved order draft priced at today's list prices, with the total. Use it when the user asks what is in their order, before submitting, or when they mention an order in progress.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        ...draftShape,
        lines: z.array(draftLine.extend({ unit_price: z.number().nullable(), line_total: z.number().nullable() })).describe("PKR; null if no longer in the catalog."),
        total: z.number().describe("PKR."),
      }),
      annotations: readOnly,
    },
    async () => {
      let draft: Draft | null;
      try {
        draft = await userState(tenant).getDraft();
      } catch (error) {
        return draftUnavailable("view_order_draft", error);
      }
      if (!draft) return { content: [{ type: "text", text: "Your draft is empty. Start one with add_to_order_draft." }], structuredContent: { ...draftOut(null), total: 0 } };
      try {
        const catalog = await catalogEntries(tenant, draft.lines.map((l) => l.sku));
        const lines = draft.lines.map((l) => {
          const price = catalog.get(l.sku)?.list_price ?? null;
          return { ...l, unit_price: price, line_total: price === null ? null : Math.round(price * l.quantity * 100) / 100 };
        });
        const total = Math.round(lines.reduce((sum, l) => sum + (l.line_total ?? 0), 0) * 100) / 100;
        const gone = lines.filter((l) => l.unit_price === null).map((l) => l.sku);
        const text =
          `Draft for ${draft.customer ? `${draft.customer.name} (${draft.customer.email})` : "no customer yet (add one before submitting)"}:\n` +
          lines.map((l) => `- ${l.quantity} x ${l.name} (${l.sku}) at ${l.unit_price ?? "?"} = ${l.line_total ?? "?"} PKR`).join("\n") +
          `\nTotal at today's prices: ${total} PKR.` +
          (gone.length ? `\nNo longer in the catalog: ${gone.join(", ")}; remove them (add_to_order_draft, mode set, quantity 0) before submitting.` : "");
        return { content: [{ type: "text", text }], structuredContent: { ...draftOut(draft), lines, total } };
      } catch (error) {
        return databaseUnavailable("view_order_draft", tenant, error);
      }
    },
  );

  server.registerTool(
    "clear_order_draft",
    {
      title: "Discard my order draft",
      description:
        "Discards the user's saved order draft without recording it. Only when the user asks to cancel or start over. " +
        "The server asks the user for a yes first (step 16); pass confirmation_code only if a previous answer gave you one.",
      inputSchema: z.object({ ...confirmFields }),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ confirmation_code, confirm_text }, ctx) => {
      try {
        // Nothing to discard: no question needed.
        const draft = await userState(tenant).getDraft();
        if (!draft || draft.lines.length === 0) return { content: [{ type: "text", text: "There was no draft to discard." }], structuredContent: { cleared: false } };
        const units = draft.lines.reduce((sum, line) => sum + line.quantity, 0);
        const decision = await confirmFirst(ctx, tenant, confirmations, "clear_order_draft", {}, { confirmation_code, confirm_text }, {
          summary: `Discard your order draft (${draft.lines.length} product line${draft.lines.length === 1 ? "" : "s"}, ${units} units${draft.customer ? ` for ${draft.customer.name}` : ""})? Nothing will be recorded.`,
        });
        if (!decision.go) return decision.reply;
        const { cleared } = await userState(tenant).clearDraft();
        return { content: [{ type: "text", text: cleared ? "Your draft was discarded. Nothing was recorded." : "There was no draft to discard." }], structuredContent: { cleared } };
      } catch (error) {
        return draftUnavailable("clear_order_draft", error);
      }
    },
  );

  server.registerTool(
    "submit_order_draft",
    {
      title: "Submit my order draft",
      description:
        "Records the user's saved order draft as one sales order dated today at today's prices, then clears the draft. Show it (view_order_draft) and get the user's OK first. " +
        "If something is missing or no longer sold, nothing is recorded and the draft is kept. An identical order from the last 10 minutes is returned (duplicate: true), not repeated.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        order_number: z.string(),
        order_date: z.string(),
        customer: z.string(),
        city: z.string(),
        lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number().describe("PKR."),
        duplicate: z.boolean(),
        draft_cleared: z.boolean().describe("False if the draft changed while saving; the newer draft is kept."),
      }),
      annotations: addsRecord,
    },
    async () => {
      const stub = userState(tenant);
      let draft: Draft | null;
      try {
        draft = await stub.getDraft();
      } catch (error) {
        return draftUnavailable("submit_order_draft", error);
      }
      const missing = !draft ? "Your draft is empty" : !draft.customer ? "The draft has no customer" : draft.lines.length === 0 ? "The draft has no lines" : null;
      if (missing || !draft?.customer) {
        return { content: [{ type: "text", text: `${missing ?? "The draft is incomplete"}. Nothing was recorded. Use add_to_order_draft to complete it.` }], isError: true };
      }
      let result;
      try {
        result = await createOrder(tenant, tenant.userId, {
          customer_email: draft.customer.email,
          order_date: new Date().toISOString().slice(0, 10),
          items: draft.lines.map((l) => ({ sku: l.sku, quantity: l.quantity })),
          allow_duplicate: false,
        });
      } catch (error) {
        return databaseUnavailable("submit_order_draft", tenant, error);
      }
      if (!result.ok) return { content: [{ type: "text", text: `${result.message} Your draft was kept as it is.` }], isError: true };
      await publishEvents(tenant, result.eventIds);
      const o = result.order;
      // Clear only AFTER Neon has a NEW order, and only the version we
      // submitted. Review fix (step 20, a bug since step 11): when the order
      // counts as a duplicate, nothing new was recorded, so the draft is kept
      // (it used to be cleared, losing a deliberate repeat order). A person
      // who really wants the same order again records it with create_order
      // and allow_duplicate, which the reply says.
      const draft_cleared = o.duplicate ? false : await stub.clearDraft(draft.version).then((r) => r.cleared, () => false);
      const head = o.duplicate
        ? `Not recorded again: ${o.order_number} for ${o.customer} on ${o.order_date} is the same order, recorded a few minutes ago.`
        : `Recorded ${o.order_number} for ${o.customer} (${o.city}) on ${o.order_date}.`;
      const tail = o.duplicate
        ? "The draft was kept. If the user confirms they want this same order a second time, record it with create_order and allow_duplicate: true, then clear the draft."
        : draft_cleared
          ? "The draft is cleared."
          : "The draft changed while the order was being saved (or could not be cleared), so it was kept: check it with view_order_draft.";
      const text = `${head}\n${o.lines.map((l) => `- ${l.quantity} x ${l.name} (${l.sku}) at ${l.unit_price} = ${l.line_total} PKR`).join("\n")}\nTotal: ${o.total} PKR. ${tail}`;
      return { content: [{ type: "text", text }], structuredContent: { ...o, draft_cleared } };
    },
  );
}
