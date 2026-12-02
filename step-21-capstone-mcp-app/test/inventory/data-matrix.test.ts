// Step 21: the data matrix for Stockroom Inventory's database (book lesson
// 19.12), the same idea as test/data-matrix.test.ts for sales:
//   1. policies: every company table is pinned: forced row-level security and
//      exactly the one-company policy (plus the two Stripe lookups, read only)
//   2. grants:   what the connector may do, table by table, pinned
//   3. roles:    nothing can skip the policies
//   4. tables:   with no company set nothing is visible; with a company set,
//                only that company's rows
// A table added later without the policy, or with a wider grant, fails here
// until this file is updated on purpose, in review.
import { beforeAll, describe, expect, it } from "vitest";
import type { Client } from "pg";
import { asInvConnector, newOrgId, seedDemo, withInvDb } from "./db";

const A = newOrgId("matrix_a");
const B = newOrgId("matrix_b");

// Every table with company rows, and what the connector may do to it.
// stock_levels also has a column grant: UPDATE (count_needed), checked below.
const GRANTS: Record<string, string[]> = {
  audit_log: ["INSERT", "SELECT"],
  billing_accounts: ["INSERT", "SELECT", "UPDATE"],
  billing_checkouts: ["INSERT", "SELECT", "UPDATE"],
  company_playbook: ["INSERT", "SELECT", "UPDATE"],
  company_settings: ["INSERT", "SELECT", "UPDATE"],
  deliveries: ["INSERT", "SELECT"],
  import_rows: ["INSERT", "SELECT"],
  import_uploads: ["INSERT", "SELECT", "UPDATE"],
  imports: ["INSERT", "SELECT", "UPDATE"],
  po_contributors: ["INSERT", "SELECT"],
  po_counters: [],
  products: ["INSERT", "SELECT", "UPDATE"],
  purchase_order_lines: ["DELETE", "INSERT", "SELECT", "UPDATE"],
  purchase_orders: ["INSERT", "SELECT", "UPDATE"],
  stock_levels: ["SELECT"],
  stock_movements: ["INSERT", "SELECT"],
  stock_settings: ["INSERT", "SELECT", "UPDATE"],
  stripe_events: ["INSERT", "SELECT"],
  supplier_items: ["INSERT", "SELECT", "UPDATE"],
  suppliers: ["INSERT", "SELECT", "UPDATE"],
};
const TABLES = Object.keys(GRANTS).sort();
const ONE_COMPANY = "(org_id = current_setting('app.tenant_id'::text, true))";

beforeAll(async () => {
  await seedDemo(A, "ridgeline");
  await seedDemo(B, "gulf");
});

describe("1. policies", () => {
  it("the pinned list is exactly the tables that have an org_id column", async () => {
    const { rows } = await withInvDb((db) =>
      db.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.columns
          WHERE table_schema = 'public' AND column_name = 'org_id' ORDER BY table_name`,
      ),
    );
    expect(rows.map((r) => r.table_name)).toEqual(TABLES);
  });

  it("every one has forced row-level security", async () => {
    const { rows } = await withInvDb((db) =>
      db.query<{ relname: string; on: boolean; forced: boolean }>(
        `SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced
           FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
        [TABLES],
      ),
    );
    expect(rows).toEqual(TABLES.map((relname) => ({ relname, on: true, forced: true })));
  });

  it("every one has exactly the one-company policy, USING and WITH CHECK, for every role", async () => {
    const { rows } = await withInvDb((db) =>
      db.query<{ tablename: string; policyname: string; cmd: string; roles: string; qual: string; with_check: string | null }>(
        `SELECT tablename, policyname, cmd, roles::text AS roles, qual, with_check
           FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname`,
      ),
    );
    const oneCompany = rows.filter((r) => r.policyname === "one_company");
    expect(oneCompany.map((r) => r.tablename)).toEqual(TABLES);
    for (const r of oneCompany) expect({ table: r.tablename, cmd: r.cmd, roles: r.roles, qual: r.qual, check: r.with_check }).toEqual({ table: r.tablename, cmd: "ALL", roles: "{public}", qual: ONE_COMPANY, check: ONE_COMPANY });
    // The only other policies: the webhook's read-only keys (0002_platform.sql).
    expect(rows.filter((r) => r.policyname !== "one_company").map((r) => [r.tablename, r.policyname, r.cmd, r.with_check])).toEqual([
      ["billing_accounts", "stripe_customer_lookup", "SELECT", null],
      ["billing_checkouts", "stripe_session_lookup", "SELECT", null],
    ]);
  });
});

describe("2. grants", () => {
  it("the connector has exactly the pinned table grants", async () => {
    const { rows } = await withInvDb((db) =>
      db.query<{ table_name: string; privilege_type: string }>(
        `SELECT table_name, privilege_type FROM information_schema.role_table_grants
          WHERE grantee = 'stockroom_app' AND table_schema = 'public' ORDER BY table_name, privilege_type`,
      ),
    );
    const actual: Record<string, string[]> = Object.fromEntries(TABLES.map((t) => [t, []]));
    for (const r of rows) (actual[r.table_name] ??= []).push(r.privilege_type);
    expect(actual).toEqual(GRANTS);
  });

  it("its only column grant is UPDATE (count_needed) on stock_levels", async () => {
    const { rows } = await withInvDb((db) =>
      db.query(
        `SELECT table_name, column_name, privilege_type FROM information_schema.column_privileges
          WHERE grantee = 'stockroom_app' AND table_schema = 'public'
            AND (table_name, privilege_type) NOT IN (SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = 'stockroom_app')`,
      ),
    );
    expect(rows).toEqual([{ table_name: "stock_levels", column_name: "count_needed", privilege_type: "UPDATE" }]);
  });

  it("nobody but a superuser holds TRUNCATE (it skips row-level security)", async () => {
    const { rows } = await withInvDb((db) =>
      db.query(
        `SELECT table_name, grantee FROM information_schema.role_table_grants
          WHERE table_schema = 'public' AND privilege_type = 'TRUNCATE' AND grantee IN ('stockroom_app', 'PUBLIC')`,
      ),
    );
    expect(rows).toEqual([]);
  });

  it("the only functions that run with the owner's rights are the two triggers, each with a fixed search_path", async () => {
    const { rows } = await withInvDb((db) =>
      db.query<{ proname: string; config: string[] | null }>(
        `SELECT proname, proconfig AS config FROM pg_proc
          WHERE pronamespace = 'public'::regnamespace AND prosecdef ORDER BY proname`,
      ),
    );
    expect(rows).toEqual([
      { proname: "apply_stock_movement", config: ["search_path=public, pg_temp"] },
      { proname: "next_po_number", config: ["search_path=public, pg_temp"] },
    ]);
  });
});

describe("3. roles", () => {
  it("the connector can't skip policies, and isn't a superuser", async () => {
    const { rows } = await withInvDb((db) =>
      db.query("SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'stockroom_app'"),
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false }]);
  });

  it("the connector can't change the schema", async () => {
    await asInvConnector(async (db) => {
      await expect(db.query("CREATE TABLE sneaky (org_id text)")).rejects.toMatchObject({ code: "42501" });
    });
  });
});

// One transaction as one company (or none), always rolled back.
async function inCompany<T>(db: Client, orgId: string | null, work: () => Promise<T>): Promise<T> {
  await db.query("BEGIN");
  try {
    if (orgId !== null) await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await work();
  } finally {
    await db.query("ROLLBACK");
  }
}

describe("4. tables", () => {
  const readable = TABLES.filter((t) => GRANTS[t]!.includes("SELECT"));

  it("with no company set, every readable table is empty", async () => {
    await asInvConnector((db) =>
      inCompany(db, null, async () => {
        for (const t of readable) {
          const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${t}`);
          expect({ t, n: rows[0].n }).toEqual({ t, n: 0 });
        }
      }),
    );
  });

  it("as each company, every row is that company's, and the core tables have data", async () => {
    for (const org of [A, B]) {
      await asInvConnector((db) =>
        inCompany(db, org, async () => {
          for (const t of readable) {
            const { rows } = await db.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE org_id <> $1)::int AS other FROM ${t}`, [org]);
            expect({ t, other: rows[0].other }).toEqual({ t, other: 0 });
            if (["products", "suppliers", "supplier_items", "stock_settings", "stock_levels", "stock_movements", "purchase_orders", "purchase_order_lines", "company_settings"].includes(t)) {
              expect({ t, any: rows[0].n > 0 }).toEqual({ t, any: true });
            }
          }
        }),
      );
    }
  });

  it("each company's PO numbers start at PO-1: no shared counter leaks how many orders others place", async () => {
    for (const org of [A, B]) {
      const { rows } = await withInvDb((db) => db.query("SELECT min(po_number) AS first FROM purchase_orders WHERE org_id = $1", [org]));
      expect(rows[0].first).toBe("PO-1");
    }
  });
});
