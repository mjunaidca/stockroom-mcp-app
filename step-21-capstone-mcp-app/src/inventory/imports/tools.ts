// Step 21: import_inventory_file and check_import (SPEC.md 5, 7.1), and the
// signed-in upload route behind the one-time link. Admins only.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { auth } from "../../platform/auth/auth";
import { forTenant } from "../../platform/db";
import { adminOnly, databaseUnavailable, readOnly } from "../../platform/server";
import { atLeast, currentTenant, logEvent, requestIdFor, type TenantContext } from "../../platform/tenant";
import { fence } from "../../platform/untrusted";
import { IMPORT_KINDS, parseCsv } from "./rules";
import { INLINE_MAX_ROWS, startImport, type StartResult } from "./start";
import { importStatus, statusResult } from "./status";
import { clientSupportsTasks, taskFor } from "./tasks";

export const UPLOAD_TTL_MINUTES = 15;
export const UPLOAD_MAX_ROWS = 5000;

const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

// A one-time link: a random token (only its hash is stored), bound to the
// company, the person and the kind, for 15 minutes.
async function makeUploadLink(tenant: TenantContext, kind: string): Promise<string> {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const hash = await sha256(token);
  await forTenant(tenant, "write", (tx) =>
    tx.query(`INSERT INTO import_uploads (org_id, token_hash, user_id, kind, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`, [
      tx.orgId,
      hash,
      tenant.userId,
      kind,
      UPLOAD_TTL_MINUTES,
    ]),
  );
  const url = new URL("/imports", env.BETTER_AUTH_URL);
  url.searchParams.set("company", tenant.orgId);
  url.searchParams.set("kind", kind);
  url.searchParams.set("token", token);
  return url.toString();
}

const startedText = (r: Extract<StartResult, { ok: true }>) =>
  `Import ${r.importId} started: ${r.rows} row(s), ${r.queued} queued in ${r.batches} batch(es)` +
  (r.refusedNow ? `, ${r.refusedNow} refused by the checks` : "") +
  (r.repeated ? `, ${r.repeated} repeated till line(s) counted once` : "") +
  (r.ignoredColumns.length ? `, ${r.ignoredColumns.length} column(s) ignored` : "") +
  `. It runs in the background: check_import with import_id ${r.importId} shows progress.` +
  // The problems and column names quote the file, so they are fenced as
  // data (Codex round 2: they used to reach the model as plain text).
  (r.firstProblems.length ? `\n${fence("First rows refused (the reasons may quote the uploaded file)", r.firstProblems.map((value, i) => ({ label: `problem ${i + 1}`, value })))}` : "") +
  (r.ignoredColumns.length ? `\n${fence("Ignored columns (names from the uploaded file)", r.ignoredColumns.map((value, i) => ({ label: `column ${i + 1}`, value })))}` : "");

export function registerImportTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "import_inventory_file",
    {
      title: "Import a CSV file",
      description:
        "Import a CSV, upload a price list, load a stock count, import till sales: starts a background import. Admins only. kind: " +
        "sales (columns date, sku, qty, reference: each receipt line becomes a sale, the same reference never counted twice), " +
        "count (sku, counted_qty: the difference is recorded), price_list (supplier, supplier_sku, sku, name, unit_cost, pack_size: costs updated, new SKUs created). " +
        `Paste up to ${INLINE_MAX_ROWS} rows as csv; for a bigger file (or none pasted) it returns a one-time link, good for ${UPLOAD_TTL_MINUTES} minutes, to upload it on Stockroom's site. ` +
        "Spreadsheet formulas in cells are refused.",
      inputSchema: z.object({
        kind: z.enum(IMPORT_KINDS),
        csv: z.string().max(60_000).optional().describe(`The CSV text, header first, up to ${INLINE_MAX_ROWS} rows. Leave out to get an upload link.`),
      }),
      outputSchema: z.object({
        import_id: z.number().nullable(),
        upload_url: z.string().nullable().describe("A one-time signed-in upload page, when the file is too big to paste."),
        rows: z.number(),
        queued: z.number(),
        refused_now: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ kind, csv }, ctx) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("import files", tenant.role);
      try {
        const parsed = csv ? parseCsv(csv) : null;
        if (!csv || (parsed?.ok && parsed.rows.length > INLINE_MAX_ROWS)) {
          const url = await makeUploadLink(tenant, kind);
          logEvent(tenant, "import_link_made", { kind });
          return {
            content: [{ type: "text", text: `${csv ? `That file has more than ${INLINE_MAX_ROWS} rows, too many to paste. ` : ""}Open this link to upload it (it works once, for ${UPLOAD_TTL_MINUTES} minutes, signed in as you): ${url}` }],
            structuredContent: { import_id: null, upload_url: url, rows: 0, queued: 0, refused_now: 0 },
          };
        }
        const r = await startImport(tenant, kind, csv, INLINE_MAX_ROWS);
        if (!r.ok) return { content: [{ type: "text", text: r.reason }], isError: true };
        // Step 21: a client that supports MCP Tasks gets a task ticket to
        // follow (tasks/get); every other client follows with check_import.
        if (clientSupportsTasks(ctx.mcpReq.envelope)) {
          const status = await importStatus(tenant, r.importId);
          if (status) {
            const { result: _result, error: _error, ...task } = taskFor(status) as ReturnType<typeof taskFor> & { result?: unknown; error?: unknown };
            return {
              resultType: "task" as const,
              ...task,
              content: [],
              structuredContent: { import_id: r.importId, upload_url: null, rows: r.rows, queued: r.queued, refused_now: r.refusedNow },
            };
          }
        }
        return { content: [{ type: "text", text: startedText(r) }], structuredContent: { import_id: r.importId, upload_url: null, rows: r.rows, queued: r.queued, refused_now: r.refusedNow } };
      } catch (error) {
        return databaseUnavailable("import_inventory_file", tenant, error);
      }
    },
  );

  server.registerTool(
    "check_import",
    {
      title: "Check an import",
      description: "Check an import, did the upload work, which rows failed: shows an import's progress (queued, running, finished or stopped), counts by outcome and the first 20 failed or refused rows with why. Admins only.",
      inputSchema: z.object({ import_id: z.number().int().positive() }),
      outputSchema: z.object({
        import_id: z.number(),
        kind: z.string(),
        state: z.enum(["in_progress", "finished", "stopped", "stalled"]),
        rows: z.number(),
        counts: z.object({ imported: z.number(), already_imported: z.number(), failed: z.number(), refused: z.number(), waiting: z.number() }),
        problems: z.array(z.object({ row: z.number(), outcome: z.string(), reason: z.string().nullable() })),
        stopped_reason: z.string().nullable(),
      }),
      annotations: readOnly,
    },
    async ({ import_id }) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("check imports", tenant.role);
      try {
        const status = await importStatus(tenant, import_id);
        if (!status) return { content: [{ type: "text", text: `There is no import ${import_id} in this company.` }], isError: true };
        return statusResult(status);
      } catch (error) {
        return databaseUnavailable("check_import", tenant, error);
      }
    },
  );
}

// POST /api/imports/upload {company, token, csv}, from our own /imports page.
const UploadBody = z.object({ company: z.string().min(1).max(100), token: z.string().min(20).max(100), csv: z.string().min(1).max(2_000_000) });

export async function importUploadRoute(request: Request): Promise<Response> {
  const reply = (status: number, message: string, extra: Record<string, unknown> = {}) => Response.json({ message, ...extra }, { status });
  const origin = request.headers.get("Origin");
  if (origin !== new URL(env.BETTER_AUTH_URL).origin || !(request.headers.get("Content-Type") ?? "").startsWith("application/json")) {
    return reply(403, "Uploads only come from Stockroom's own page.");
  }
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return reply(401, "Sign in first.");
  const parsed = UploadBody.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply(400, "The upload was incomplete. Ask for a new link in the chat.");
  const { company, token, csv } = parsed.data;
  const who = await currentTenant(company, session.user.id, requestIdFor(request));
  if (!who.ok || !atLeast(who.ctx.role, "admin")) return reply(403, "Only an admin of this company can import files.");
  // Use the link: exactly once, before it expires, by the person it was made for.
  const hash = await sha256(token);
  const [link] = await forTenant(who.ctx, "write", (tx) =>
    tx.query<{ kind: (typeof IMPORT_KINDS)[number] }>(
      `UPDATE import_uploads SET used_at = now()
        WHERE org_id = $1 AND token_hash = $2 AND user_id = $3 AND used_at IS NULL AND expires_at > now()
        RETURNING kind`,
      [tx.orgId, hash, who.ctx.userId],
    ),
  );
  if (!link) return reply(403, "This link has been used, has expired, or was made for someone else. Ask for a new one in the chat.");
  const r = await startImport(who.ctx, link.kind, csv, UPLOAD_MAX_ROWS);
  if (!r.ok) return reply(422, r.reason);
  return reply(200, startedText(r).replace("check_import with import_id", "In the chat, ask to check import"), { importId: r.importId });
}
