// The data matrix (book lesson 19.12): act as one company against every
// table, every write, one shared connection, every role and every tool, and
// find nothing of another company's. Five groups:
//   1. tables:  each table, with no company set and with each company set
//   2. writes:  every way the connector might write another company's rows
//   3. pooling: one connection, two companies, 200 transactions in a row
//   4. roles:   nothing can skip the policies, and nothing works around them
//   5. tools:   every tool as company A, with a log of every SQL statement it
//               ran (the "query check"), identical not-found replies, and
//               concurrent callers from two companies
//
// Companies A and B both get the demo sales, plus one customer and order
// only they have (the markers), so any leak is easy to spot.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callTool } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { newUser, type TestUser } from "./users";

let a: TestUser;
let b: TestUser;
let empty: TestUser;

const MARK = { a: "Alpha Only Traders", b: "Bravo Only Traders" };
const EMAIL = { a: "buyer@alpha-only.pk", b: "buyer@bravo-only.pk" };
const ORDER = { a: "SO-8001", b: "SO-9001" };

// The company tables: every table with an org_id column, found from the
// catalog, so a table added later is in the matrix without anyone listing it.
let companyTables: string[] = [];
// The tables the connector is allowed to read.
const READABLE = ["public.categories", "public.products", "public.customers", "public.orders", "public.order_items", "staging.flat_sales"];
// Step 07: company_settings is readable too, but holds no rows until a
// company saves settings, so it is checked apart from the sales tables.
// Step 08: the policy documents and passages are readable too, and empty
// until a company loads its policies.
// Step 10: company_playbook too, empty until an admin writes one.
// Step 12: imports and import_outcomes, empty until an admin imports orders.
// Step 13: reports, empty until someone asks for a year-end report.
// Step 15: events and event_subscriptions, empty until an order is recorded
// or a client subscribes to a webhook.
const READABLE_ANY = [
  ...READABLE,
  "public.company_settings",
  "public.policy_documents",
  "public.policy_passages",
  "public.company_playbook",
  "public.import_outcomes",
  "public.imports",
  "public.reports",
  "public.events",
  "public.event_subscriptions",
  // Step 16: the audit log, empty until someone changes something.
  "public.audit_log",
  // Step 20: billing, empty until a company pays (a company with no row is
  // on Free).
  "public.billing_accounts",
  "public.billing_checkouts",
  "public.stripe_events",
];

// The connector role's own connection, the same address the Worker's
// HYPERDRIVE binding uses in tests.
async function asConnector<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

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

// Runs a statement that must fail, and returns the Postgres error code.
async function failure(db: Client, sql: string, params: unknown[] = []): Promise<string> {
  await db.query("SAVEPOINT attempt");
  try {
    await db.query(sql, params);
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT attempt");
    return (error as { code: string }).code;
  }
  throw new Error(`expected this to fail, but it ran: ${sql}`);
}

async function plantMarker(company: TestUser, which: "a" | "b") {
  await withTestDb(async (db) => {
    const { rows } = await db.query<{ customer_id: number }>(
      "INSERT INTO customers (org_id, email, name, city) VALUES ($1, $2, $3, 'Karachi') RETURNING customer_id",
      [company.orgId, EMAIL[which], MARK[which]],
    );
    const { rows: [order] } = await db.query<{ order_id: number }>(
      "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, $2, $3, '2026-11-02') RETURNING order_id",
      [company.orgId, ORDER[which], rows[0]!.customer_id],
    );
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, product_id, 4000, list_price FROM products WHERE org_id = $1 AND sku = 'SAF-10'`,
      [company.orgId, order!.order_id],
    );
  });
}

beforeAll(async () => {
  a = await newUser("matrix-a");
  b = await newUser("matrix-b");
  empty = await newUser("matrix-empty");
  await seedCompany(a.orgId);
  await seedCompany(b.orgId);
  await plantMarker(a, "a");
  await plantMarker(b, "b");
  companyTables = await withTestDb(async (db) =>
    (
      await db.query<{ t: string }>(
        `SELECT table_schema || '.' || table_name AS t FROM information_schema.columns
          WHERE column_name = 'org_id' AND table_schema IN ('public', 'staging') ORDER BY 1`,
      )
    ).rows.map((r) => r.t),
  );
});

describe("1. tables", () => {
  it("finds the twenty-three company tables", () => {
    // Step 10: company_playbook is the fourteenth. Step 12: imports and
    // import_outcomes are the fifteenth and sixteenth. Step 13: reports.
    // Step 15: events and event_subscriptions.
    // Step 16: audit_log. Step 20: billing_accounts, billing_checkouts,
    // stripe_events.
    expect(companyTables).toHaveLength(23);
    for (const t of READABLE_ANY) expect(companyTables).toContain(t);
  });

  it("with no company set, the connector sees no row in any table (fails closed)", async () => {
    await asConnector(async (db) => {
      for (const table of companyTables) {
        await inCompany(db, null, async () => {
          if (READABLE_ANY.includes(table)) {
            const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`);
            expect(rows[0]!.n, table).toBe(0);
          } else {
            // Not granted at all: refused before row-level security is asked.
            expect(await failure(db, `SELECT count(*) FROM ${table}`), table).toBe("42501");
          }
        });
      }
    });
  });

  it("with a company set, even SELECT * with no WHERE sees only that company's rows", async () => {
    await asConnector(async (db) => {
      for (const company of [a, b, empty]) {
        for (const table of READABLE) {
          await inCompany(db, company.orgId, async () => {
            const { rows } = await db.query<{ org_id: string }>(`SELECT org_id FROM ${table}`);
            if (company !== empty) expect(rows.length, table).toBeGreaterThan(0);
            for (const row of rows) expect(row.org_id, table).toBe(company.orgId);
          });
        }
      }
    });
  });

  it("an empty company setting is the same as none", async () => {
    await asConnector((db) =>
      inCompany(db, "", async () => {
        expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders")).rows[0]!.n).toBe(0);
      }),
    );
  });
});

describe("2. writes", () => {
  it("refuses an order written for another company (WITH CHECK)", async () => {
    await asConnector((db) =>
      inCompany(db, a.orgId, async () => {
        const { rows } = await db.query<{ customer_id: number }>("SELECT customer_id FROM customers LIMIT 1");
        // 42501 here is "new row violates row-level security policy".
        expect(
          await failure(db, "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-5555', $2, '2026-11-01')", [
            b.orgId,
            rows[0]!.customer_id,
          ]),
        ).toBe("42501");
      }),
    );
  });

  it("refuses an order line of company A that points at company B's order (the tenant foreign key)", async () => {
    const bOrderId = await withTestDb(
      async (db) => (await db.query<{ id: number }>("SELECT order_id AS id FROM orders WHERE org_id = $1 AND order_number = $2", [b.orgId, ORDER.b])).rows[0]!.id,
    );
    await asConnector((db) =>
      inCompany(db, a.orgId, async () => {
        const aHasIt = (await db.query("SELECT 1 FROM orders WHERE order_id = $1", [bOrderId])).rowCount;
        // Only meaningful if A has no order with that id of its own.
        if (!aHasIt) {
          expect(
            await failure(db, "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, 1, 1, 1)", [a.orgId, bOrderId]),
          ).toBe("23503"); // foreign key violation
        }
      }),
    );
  });

  it("has no UPDATE, DELETE or TRUNCATE, and READ ONLY transactions refuse inserts", async () => {
    await asConnector(async (db) => {
      await inCompany(db, a.orgId, async () => {
        expect(await failure(db, "UPDATE orders SET order_date = order_date")).toBe("42501");
        expect(await failure(db, "DELETE FROM order_items")).toBe("42501");
        expect(await failure(db, "TRUNCATE orders CASCADE")).toBe("42501");
        expect(await failure(db, "INSERT INTO customers (org_id, email, name, city) VALUES ($1, 'x@y.pk', 'X', 'Y')", [a.orgId])).toBe("42501");
        expect(await failure(db, "CREATE TABLE public.sneaky (x int)")).toBe("42501");
      });
      await db.query("BEGIN READ ONLY");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [a.orgId]);
      expect(await failure(db, "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-5556', 1, '2026-11-01')", [a.orgId])).toBe("25006");
      await db.query("ROLLBACK");
    });
  });
});

describe("3. one pooled connection, two companies", () => {
  it("200 transactions in a row each see only their own company, and nothing is left between them", async () => {
    await asConnector(async (db) => {
      for (let i = 0; i < 200; i++) {
        const [me, mine, theirs] = i % 2 ? [a, MARK.a, MARK.b] : [b, MARK.b, MARK.a];
        await db.query("BEGIN READ ONLY");
        await db.query("SELECT set_config('app.tenant_id', $1, true)", [me.orgId]);
        const { rows } = await db.query<{ name: string }>("SELECT name FROM customers WHERE name LIKE '% Only Traders'");
        expect(rows.map((r) => r.name)).toEqual([mine]);
        expect(rows.map((r) => r.name)).not.toContain(theirs);
        await db.query("COMMIT");
        // After COMMIT the setting is gone, so this connection, handed to
        // the next request, sees nothing until that request names its company.
        const after = await db.query<{ setting: string | null; n: number }>(
          "SELECT current_setting('app.tenant_id', true) AS setting, (SELECT count(*)::int FROM orders) AS n",
        );
        expect(after.rows[0]!.setting || null).toBeNull();
        expect(after.rows[0]!.n).toBe(0);
      }
    });
  });
});

describe("4. roles", () => {
  it("the connector is no superuser, can't skip row-level security and inherits nothing that can", async () => {
    await withTestDb(async (db) => {
      const { rows } = await db.query<{ rolsuper: boolean; rolbypassrls: boolean; rolcreaterole: boolean; rolcreatedb: boolean }>(
        "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = 'stockroom_app'",
      );
      expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false });
      // Every role it belongs to, directly or not (on Neon this would show
      // neon_superuser if the role had been made in the console).
      const member = await db.query<{ rolname: string; rolbypassrls: boolean; rolsuper: boolean }>(
        `SELECT r.rolname, r.rolbypassrls, r.rolsuper FROM pg_roles r
          WHERE r.rolname <> 'stockroom_app' AND pg_has_role('stockroom_app', r.oid, 'MEMBER')`,
      );
      expect(member.rows.filter((r) => r.rolbypassrls || r.rolsuper || r.rolname === "neon_superuser")).toEqual([]);
    });
  });

  it("every company table has row-level security enabled AND forced, with one policy using app.tenant_id both ways", async () => {
    await withTestDb(async (db) => {
      const { rows } = await db.query<{ t: string; enabled: boolean; forced: boolean }>(
        `SELECT n.nspname || '.' || c.relname AS t, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname || '.' || c.relname = ANY($1)`,
        [companyTables],
      );
      expect(rows).toHaveLength(companyTables.length);
      for (const row of rows) expect(row, row.t).toMatchObject({ enabled: true, forced: true });

      const policies = await db.query<{ t: string; permissive: string; qual: string | null; with_check: string | null }>(
        "SELECT schemaname || '.' || tablename AS t, permissive, qual, with_check FROM pg_policies WHERE schemaname IN ('public', 'staging')",
      );
      // Step 20: the only extra policies anywhere: the Stripe webhook's
      // narrow keys, SELECT only, each opening exactly the row whose Stripe
      // ID equals a setting the webhook sets after checking the signature.
      const LOOKUPS: Record<string, string> = {
        "public.billing_checkouts": "(stripe_session_id = current_setting('app.stripe_session'::text, true))",
        "public.billing_accounts": "(stripe_customer_id = current_setting('app.stripe_customer'::text, true))",
      };
      const lookups = await db.query<{ t: string; cmd: string; qual: string; with_check: string | null }>(
        "SELECT schemaname || '.' || tablename AS t, cmd, qual, with_check FROM pg_policies WHERE policyname LIKE 'stripe_%'",
      );
      expect(lookups.rows.map((p) => p.t).sort()).toEqual(Object.keys(LOOKUPS).sort());
      for (const p of lookups.rows) expect(p, p.t).toMatchObject({ cmd: "SELECT", qual: LOOKUPS[p.t], with_check: null });
      for (const table of companyTables) {
        const own = policies.rows.filter((p) => p.t === table && !(table in LOOKUPS && p.qual === LOOKUPS[table]));
        // Permissive policies are OR'ed: one extra USING (true) would open
        // the table, so each table has exactly one (plus, on two billing
        // tables, the lookup key checked above).
        expect(own, table).toHaveLength(1);
        const rule = "(org_id = current_setting('app.tenant_id'::text, true))";
        expect(own[0]!.qual, table).toBe(rule);
        expect(own[0]!.with_check, table).toBe(rule);
      }
    });
  });

  it("nobody may TRUNCATE a company table, and the connector has only the grants each tool needs", async () => {
    await withTestDb(async (db) => {
      for (const table of companyTables) {
        const { rows } = await db.query<{ app: boolean; owner: boolean }>(
          "SELECT has_table_privilege('stockroom_app', $1, 'TRUNCATE') AS app, has_table_privilege(current_user, $1, 'TRUNCATE') AS owner",
          [table],
        );
        // Locally the owner is a superuser, who can do anything regardless;
        // the privilege check still shows what was granted.
        expect(rows[0]!.app, table).toBe(false);
      }
      const grants = await db.query<{ t: string; privilege_type: string }>(
        `SELECT table_schema || '.' || table_name AS t, privilege_type FROM information_schema.role_table_grants
          WHERE grantee = 'stockroom_app' ORDER BY 1, 2`,
      );
      expect(grants.rows.map((g) => `${g.t} ${g.privilege_type}`)).toEqual([
        // Step 16: the audit log is append-only for the Worker.
        "public.audit_log INSERT",
        "public.audit_log SELECT",
        // Step 20: billing rows are created and updated, never deleted;
        // Stripe events are written once.
        "public.billing_accounts INSERT",
        "public.billing_accounts SELECT",
        "public.billing_accounts UPDATE",
        "public.billing_checkouts INSERT",
        "public.billing_checkouts SELECT",
        "public.billing_checkouts UPDATE",
        "public.categories SELECT",
        // Step 10: update_company_playbook upserts; no DELETE (an empty
        // playbook is simply not offered).
        "public.company_playbook INSERT",
        "public.company_playbook SELECT",
        "public.company_playbook UPDATE",
        "public.company_settings INSERT",
        "public.company_settings SELECT",
        "public.company_settings UPDATE",
        "public.customers SELECT",
        // Step 15: subscriptions are made, refreshed and removed by their
        // owner; events are written once and never changed or deleted.
        "public.event_subscriptions DELETE",
        "public.event_subscriptions INSERT",
        "public.event_subscriptions SELECT",
        "public.event_subscriptions UPDATE",
        "public.events INSERT",
        "public.events SELECT",
        // Step 12: an import's history is kept: outcomes are written once
        // and never changed; an import only gets its stop reason updated.
        "public.import_outcomes INSERT",
        "public.import_outcomes SELECT",
        "public.imports INSERT",
        "public.imports SELECT",
        "public.imports UPDATE",
        "public.order_items INSERT",
        "public.order_items SELECT",
        "public.orders INSERT",
        "public.orders SELECT",
        // Step 08: add_policy_document replaces a document (DELETE cascades
        // to its passages) and inserts the new passages. Still no UPDATE.
        "public.policy_documents DELETE",
        "public.policy_documents INSERT",
        "public.policy_documents SELECT",
        "public.policy_passages INSERT",
        "public.policy_passages SELECT",
        "public.products SELECT",
        // Step 13: reports are started and moved through their stages,
        // never deleted (a published report is a business record).
        "public.reports INSERT",
        "public.reports SELECT",
        "public.reports UPDATE",
        "public.stripe_events INSERT",
        "public.stripe_events SELECT",
        "staging.flat_sales SELECT",
      ]);
    });
  });

  it("there is no SECURITY DEFINER function, view or materialized view the connector could read through", async () => {
    await withTestDb(async (db) => {
      const definers = await db.query(
        `SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE p.prosecdef AND n.nspname IN ('public', 'staging')`,
      );
      expect(definers.rows).toEqual([]);
      // A view runs with its owner's rights unless it is security_invoker.
      const views = await db.query<{ v: string; kind: string; options: string[] | null }>(
        `SELECT n.nspname || '.' || c.relname AS v, c.relkind AS kind, c.reloptions AS options
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'staging')`,
      );
      const unsafe = views.rows.filter((v) => v.kind === "m" || !(v.options ?? []).includes("security_invoker=true"));
      expect(unsafe).toEqual([]);
    });
  });
});

describe("5. through the tools", () => {
  // Every statement the tools send to Postgres during this group, with its
  // parameters: the "query check". Recorded by watching the pg driver.
  const statements: { sql: string; params: unknown[] }[] = [];
  let spy: ReturnType<typeof vi.spyOn> | undefined;

  beforeAll(() => {
    const original = Client.prototype.query;
    spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      if (typeof args[0] === "string") statements.push({ sql: args[0], params: Array.isArray(args[1]) ? args[1] : [] });
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as never);
  });
  afterAll(() => spy?.mockRestore());

  // Every tool, with arguments that reach every query it has. The flag says
  // whether the answer must show company A's own marker: a tool that comes
  // back empty for its own company has lost its company (it "failed closed",
  // which is safe but still a bug, such as a query run outside forTenant).
  const CALLS: [string, Record<string, unknown>, boolean][] = [
    ["describe_schema", { include_staging: true }, false],
    ["answer_business_question", { question: "repeat_customers", limit: 50 }, true],
    ["answer_business_question", { question: "lapsed_customers", to: "2026-11-27", limit: 50 }, false],
    ["answer_business_question", { question: "repeat_customers", limit: 50 }, true],
    ["compare_designs", { comparison: "customer_details" }, false],
    ["compare_designs", { comparison: "revenue_by_product" }, false],
    ["list_orders", { limit: 50 }, true],
    ["list_orders", { customer: "Only Traders", limit: 50 }, true],
    ["list_orders", { product: "SAF-10", limit: 50 }, true],
    ["get_sales_summary", { group_by: "customer", limit: 50 }, true],
    ["get_sales_summary", { group_by: "product", limit: 50 }, false],
    ["create_order", { customer_email: EMAIL.a, items: [{ sku: "SAF-10", quantity: 1 }], allow_duplicate: true }, true],
    ["list_company_members", {}, false],
  ];

  it("company A's answers from every tool contain its own rows and nothing of company B's", async () => {
    statements.length = 0;
    const replies: string[] = [];
    for (const [tool, args, showsMarker] of CALLS) {
      const reply = await callTool(tool, args, a);
      const text = JSON.stringify(reply.result);
      expect(reply.result?.isError, tool).toBeFalsy();
      if (showsMarker) expect(text, `${tool} ${JSON.stringify(args)}`).toContain(MARK.a);
      replies.push(text);
    }
    const all = replies.join("\n");
    expect(all).not.toContain(MARK.b);
    expect(all).not.toContain(EMAIL.b);
    expect(all).not.toContain(ORDER.b);
    expect(all).not.toContain(b.orgId);
  });

  it("every statement that touches a company table names the caller's company as $1 (the query check)", () => {
    const business = /\b(audit_log|events|event_subscriptions|reports|imports|import_outcomes|company_playbook|company_settings|policy_documents|policy_passages|categories|products|customers|orders|order_items|flat_sales|order_lines_1nf|orders_2nf|products_2nf|order_items_2nf)\b/;
    const touching = statements.filter((s) => business.test(s.sql));
    expect(touching.length).toBeGreaterThan(20);
    for (const { sql, params } of touching) {
      const where = sql.replace(/\s+/g, " ").slice(0, 120);
      // Row-level security would hide a forgotten filter, so the matrix in
      // group 1 can't see this bug. This check can: the company must be the
      // first parameter, and a read must filter on it.
      expect(params[0], where).toBe(a.orgId);
      if (!/^\s*INSERT\b/i.test(sql)) expect(sql, where).toMatch(/\borg_id = \$1\b/);
    }
  });

  it("company B's customer is 'not found' in exactly the words of a customer nobody has", async () => {
    const theirs = await callTool("create_order", { customer_email: EMAIL.b, items: [{ sku: "SAF-10", quantity: 1 }] }, a);
    const nobody = await callTool("create_order", { customer_email: "buyer@nobody-at-all.pk", items: [{ sku: "SAF-10", quantity: 1 }] }, a);
    expect(theirs.result?.isError).toBe(true);
    expect(theirs.result!.content[0]!.text.replace(EMAIL.b, "<email>")).toBe(nobody.result!.content[0]!.text.replace("buyer@nobody-at-all.pk", "<email>"));

    const searchTheirs = await callTool("list_orders", { customer: EMAIL.b }, a);
    const searchNobody = await callTool("list_orders", { customer: "buyer@nobody-at-all.pk" }, a);
    expect(searchTheirs.result).toEqual(searchNobody.result);
  });

  // 20 pairs, not more: in tests there is no Hyperdrive pool, so each call
  // opens its own connection, and the local Postgres allows 100 in all. With
  // 50 pairs some calls got "could not be reached" (book lesson 19.17 found
  // the same). In production Hyperdrive queues callers onto its pool instead.
  it("20 concurrent pairs of callers from A and B each get only their own answer", async () => {
    const ask = (who: TestUser) => callTool("list_orders", { customer: "Only Traders" }, who);
    const pairs = await Promise.all(Array.from({ length: 20 }, () => Promise.all([ask(a), ask(b)])));
    for (const [fromA, fromB] of pairs) {
      expect(fromA.result?.isError).toBeFalsy();
      expect(fromB.result?.isError).toBeFalsy();
      expect(JSON.stringify(fromA.result)).toContain(ORDER.a);
      expect(JSON.stringify(fromA.result)).not.toContain(ORDER.b);
      expect(JSON.stringify(fromB.result)).toContain(ORDER.b);
      expect(JSON.stringify(fromB.result)).not.toContain(ORDER.a);
    }
  });
});
