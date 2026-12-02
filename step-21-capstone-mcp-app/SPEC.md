# Stockroom Inventory spec (v1), approved 2026-12-01

The living copy is https://claude.ai/artifact/YcLcZMstv6uSQB2tgq2joJ. This file is the copy the code is built and reviewed against; if the two differ, the living copy wins and this file is updated in the same change.

## 1. Goal

Staff keep the shelf full without overbuying by asking Claude or ChatGPT.

Acceptance:

- (a) A clerk asks for an item by name or SKU and sees on hand, on order and expected date in one reply.
- (b) "What should I order this week?" returns lines grouped by supplier, each with a reason, turned into draft POs with one click per supplier.
- (c) A PO over the company's limit cannot be sent until a manager approves; every delivery, sale import and count changes stock through a recorded movement.

## 2. Roles

Roles are re-read from the database on every call.

| Role | May |
| --- | --- |
| member | check stock, track POs, dashboard, draft/submit PO, receive delivery, adjust within limits |
| admin | everything a member may, plus larger adjustments with confirmation, approve/reject/cancel PO, stock settings, suppliers, imports, invite/remove members (not owners) |
| owner | everything an admin may, plus the approval limit, plan and billing |

Approval limit, default $2,500: at or under it, submit auto-approves; above it, an admin or owner approves. A supplier's orders auto-approved in the last 7 days count toward the limit, so a split order waits too. Nobody who made a PO (created it, added lines or submitted it) approves it when it needs a manager, unless they are the owner of a company with no other admin; the approval confirmation is sealed to the PO's version and total (review round 3).

## 3. Rules

### 3.1 Ledger

Movements are `received | sold | adjusted | counted`, with product, signed qty, unit cost (received), reason, who, when and source (delivery, import row, manual). `on_hand` is updated in the same transaction; a test proves `on_hand = sum(movements)`. Manual changes may not go below zero; a sales import row may (flag `count_needed`). Movements are never edited; mistakes are corrected with a new `adjusted` movement.

### 3.2 Reorder

- **On order** = ordered − received, for POs that are `approved | sent | partly_received`.
- **In draft** = qty on `draft` or `submitted` POs, shown beside suggestions, not counted as available.
- **Available** = on hand + on order.
- A product **needs reorder** when it has a reorder point and available ≤ reorder point.
- **Suggested qty** = reorder_qty, raised so available ends above the reorder point, minus in draft, rounded up to pack size.
- **Supplier** = the preferred supplier; with none, the line is listed under "no supplier set" and cannot be drafted.
- No reorder point but 90 days of sales: suggest one = ceil(avg daily sales × (lead time + 7)); a manager accepts it with `save_product`.
- Every line has a reason, e.g. "12 on hand, 0 on order, reorder point 20, buy 48 (pack of 12), 9-day lead time".
- Per supplier: total, gap to the minimum order, gap to free freight.

### 3.3 PO states

| From | To | Who | Notes |
| --- | --- | --- | --- |
| new | draft | member+ | one open draft per supplier; drafting again adds to it |
| draft | submitted | member+ | at least one line; total ≤ limit goes straight to approved |
| submitted | approved, or draft (rejected with reason) | admin+ | confirmation above the limit |
| approved | sent | member+ | sets the sent date, expected = today + supplier lead time, returns a printable PO |
| sent | partly_received / received | member+ | via `receive_delivery` only |
| draft, submitted, approved, or sent with nothing received | cancelled | admin+ | destructive, confirmation |

No other transitions. **Late** = sent or partly received and today is past the expected date, computed on read (no job, no Workflow).

### 3.4 Receiving

PO, the supplier's packing-slip number, qty per line; a `received` movement at the line's unit cost. The slip is unique per PO, so a retry is a no-op. Over-delivery is accepted with a note. All lines full → received, else partly received; an admin can close short with a reason.

### 3.5 Adjustments

Reasons: `damaged | lost | found | returned_to_supplier | other` (+ note). A count writes the difference as `counted`. Staff limit: ≤ $500 value and ≤ max(20% of on hand, 5 units), counted over one person's manual changes to one product in a rolling 24 hours; beyond that, an admin confirms. Stock value = on hand × the preferred supplier's current unit cost (not FIFO or average; a known v1 limit).

## 4. Data model

As built in Prompt D: `db/migrations/0001_roles_rls.sql`, `0002_platform.sql`, `0003_inventory.sql`.

## 5. Tools

Every tool: Zod 4 input, no company or user id, structured output plus a one-line summary, recoverable errors.

| Tool | Input | Kind |
| --- | --- | --- |
| `check_stock` | query 1–80, only_low, limit 1–25 (each row also has the preferred supplier's cost and pack, added after the acceptance run) | read |
| `show_inventory_dashboard` | parts `kpis | low_stock | late_orders | slow_stock | value_by_supplier`, period | read |
| `review_reorders` | supplier? | read |
| `draft_purchase_order` | supplier, lines [sku, qty] 1–100 (qty is the line total, 0 removes) | write, idempotent |
| `submit_purchase_order` | po_number | write |
| `approve_purchase_order` | po_number, decision approve/reject, reason | admin, confirmation above limit |
| `send_purchase_order` | po_number | write, idempotent; returns a link to the printable `/po/<number>` |
| `track_purchase_orders` | status open/late/all, supplier, po_number | read |
| `receive_delivery` | po_number, slip_number, lines [sku, qty], note, close_short (admin) | write, idempotent by slip |
| `adjust_stock` | sku, kind adjusted/counted, qty, reason, note | destructive, confirmation above limit |
| `cancel_purchase_order` | po_number, reason | admin, destructive, confirmation |
| `save_product` | sku, name, unit, reorder_point, reorder_qty, preferred_supplier, bin | admin, idempotent upsert |
| `save_supplier` | name, lead_time_days, min_order_value, free_freight_over, payment_terms, contact_email | admin, idempotent |
| `import_inventory_file` | kind sales/count/price_list, csv inline up to 200 rows, else a one-time 15-minute upload link to the signed-in `/imports` page bound to company, user and kind | admin |
| `check_import` | import_id | admin, read (status, counts, first 20 failed rows) |
| `stock_history` | sku, kind?, limit 1–50 | read (who, when, why; section 9b) |
| `get_company_playbook` | none | read (section 9b) |
| `update_company_playbook` | sections [title, items] | admin, destructive, confirmation (section 9b) |
| `list_audit_log` | tool?, limit | admin, read (section 9b) |

Platform tools: `get_my_plan`, `upgrade_plan`, `update_company_settings` (owner), `list_company_members`, `invite_member`, `remove_member`.

Scopes: read tools `stockroom:read`, writes `stockroom:write`, admin tools `stockroom:admin`, plus the role check. Products are named by SKU or words; several matches return candidates. Descriptions start with the intent words.

## 6. Widgets

Stock table (`check_stock`; add-to-draft per row), reorder form (`review_reorders`; editable qty; Create draft per supplier), PO card (PO tools; Submit, Approve/Reject for admins, Mark sent, Print via `ui/open-link` to `/po/<number>`), dashboard; plus plan-usage. `color-scheme: light dark`; at most 50 rows per payload. ChatGPT: the two-call confirmation fallback.

## 7. Background work and plans

### 7.1 Imports via Queues

- `sales` (date, sku, qty, reference, optional line) → `sold` per (reference, sku); different lines are summed, a till line exported twice (same reference and line, or without `line` the same date, reference, sku and qty) counts once and is reported.
- `count` (sku, counted_qty) → `counted` difference.
- `price_list` (supplier, supplier_sku, sku, name, unit_cost, pack_size) → upsert `supplier_items`, create the product if new.

Batches of 100, one `forTenant` transaction each, per-row outcomes, re-check the importer's role and plan before each batch, the DLQ marks the import stuck, formula cells rejected.

### 7.2 Plans

| Plan | Price | Users | Stocked products | Imports a month |
| --- | --- | --- | --- | --- |
| Free | $0 | 2 | 100 | 2 |
| Inventory | $79/month | 10 | 10,000 | 60 |
| Enterprise | by hand | | | |

Setup $299, invoiced by hand. Limits are counted by query in the same transaction with the billing row locked; no unit meter, no Durable Object. Stripe Checkout and the portal live on `/billing`; plan changes only via the signed webhook.

## 8. Platform

Modular monolith: the platform never imports the product, `src/index.ts` is the composition root, a boundary test enforces it.

Resources: Worker `stockroom-inventory` (+ `-staging`), D1 `stockroom-inventory-auth` (+ staging), Neon project `stockroom-inventory` with branches `main` and `staging`, Hyperdrive per branch (caching off, app role), queues `stockroom-inventory-imports` (+ dlq, + staging), Stripe product "Stockroom Inventory" $79, connector "Stockroom Inventory" in Claude and ChatGPT.

Build order: baseline, rename, reorganise, schema + isolation, delete sales, rules → tools → widgets per feature, extras, security / evals / staging / production / NOTES / CLIENT.

## 9. Quality

Threats and tests: cross-tenant; staff self-approval and demotion; injection in supplier and PO notes and CSV; CSV formulas; a replayed confirmation; an import that continues after the importer is removed or the plan lapses; duplicate queue delivery; billing tampering as in step 20.

Tests: rules (no database), integration (local Postgres 17), tenancy. Evals: 25 prompts including 5 traps, in claude.ai, Claude Desktop and ChatGPT. Observability: a JSON log line and a span per tool call.

## 9b. Added in the final pass (2026-12-02, Muhammad's delegation)

- **Skills over MCP** (an extension): a shared `weekly-reorder-review` skill (how to walk an owner through the Monday review with the tools) and a per-company `company-playbook` skill rendered from `company_playbook` (preferred suppliers, items never to order, who signs off), listed only to that company's members, `cacheScope: private`. Rules stay in code; judgment goes in skills. Tools `get_company_playbook` (any member; the fallback for ChatGPT, which doesn't request skills) and `update_company_playbook` (owner or admin, confirmation).
- **MCP Tasks for CSV imports** (an extension): `import_inventory_file` returns a task ticket to clients that declare Tasks; `tasks/get` and `tasks/cancel` read and stop the import through the imports table and the Queue (no Workflow). `check_import` stays the fallback for every other client.
- **`stock_history`** (sku, kind, limit; any member): one product's movements with who, when and why: CLIENT.md acceptance test 5.
- **`list_audit_log`** (owner or admin): who did what, by email.

## 10. Out of scope for v1

QuickBooks sync, barcodes, multiple warehouses, lots and expiry, emailing POs, supplier portals, Workflows, Events, search by meaning, SSO, the dedicated database tier, directory listing. (Skills and Tasks moved into v1 in section 9b.)

Open-question defaults: staff may send once approved; limit $2,500; Free is 2 users and 100 products; Neon staging is a branch; team tools stay in chat.
