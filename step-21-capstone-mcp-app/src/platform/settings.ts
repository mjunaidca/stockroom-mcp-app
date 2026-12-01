// Each company's own settings (book lesson 19.11): one row per company in
// the business database, under row-level security. A company with no row
// uses the defaults below (the same values as the column defaults in
// db/migrations/0002_platform.sql), and says so (isDefault).
//
// Step 21: no Workers KV cache any more. The sales assistant cached settings
// because every order read them; Stockroom Inventory reads them inside the
// same transaction as the rule that needs them (an approval or an
// adjustment limit), and a limit that may be a minute stale is not good
// enough for a money rule. One indexed row in that transaction costs nothing.
import { forTenant, type TenantRoute, type TenantTx } from "./db";
import type { TenantContext } from "./tenant";

export interface CompanySettings {
  currency: string;
  fiscalYearStartMonth: number;
  // A PO whose total is above this needs an admin's approval (SPEC.md 2).
  approvalLimit: number;
  // A stock adjustment beyond any of these needs an admin (SPEC.md 3.5).
  adjustLimitValue: number;
  adjustLimitPct: number;
  adjustLimitUnits: number;
  // True when the company has never saved settings and these are the defaults.
  isDefault: boolean;
  updatedAt: string | null;
}

export const DEFAULT_SETTINGS: CompanySettings = {
  currency: "USD",
  fiscalYearStartMonth: 1,
  approvalLimit: 2500,
  adjustLimitValue: 500,
  adjustLimitPct: 20,
  adjustLimitUnits: 5,
  isDefault: true,
  updatedAt: null,
};

type Tenant = TenantRoute & Pick<TenantContext, "userId">;

// Inside a transaction the caller already holds (so a rule and the settings
// it depends on are read together).
export async function readSettings(tx: TenantTx): Promise<CompanySettings> {
  const [row] = await tx.query<{
    currency: string;
    fy: number;
    approval_limit: number;
    adjust_value: number;
    adjust_pct: number;
    adjust_units: number;
    updated_at: string;
  }>(
    `SELECT currency, fiscal_year_start_month AS fy, approval_limit::float8 AS approval_limit,
            adjust_limit_value::float8 AS adjust_value, adjust_limit_pct AS adjust_pct, adjust_limit_units AS adjust_units,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
       FROM company_settings WHERE org_id = $1`,
    [tx.orgId],
  );
  if (!row) return DEFAULT_SETTINGS;
  return {
    currency: row.currency,
    fiscalYearStartMonth: row.fy,
    approvalLimit: row.approval_limit,
    adjustLimitValue: row.adjust_value,
    adjustLimitPct: row.adjust_pct,
    adjustLimitUnits: row.adjust_units,
    isDefault: false,
    updatedAt: row.updated_at,
  };
}

export const getSettings = (tenant: Tenant): Promise<CompanySettings> => forTenant(tenant, "read", readSettings);

export interface SettingsChange {
  currency?: string;
  fiscal_year_start_month?: number;
  approval_limit?: number;
  adjust_limit_value?: number;
  adjust_limit_pct?: number;
  adjust_limit_units?: number;
}

// Upserts only the fields given (a field left out keeps its value, or its
// default on the first save), and returns the settings after the change.
// Every parameter carries an explicit cast: without it Postgres guesses the
// type from the default beside it in coalesce (2500 is an integer), and a
// limit of 1111.11 would be refused as "not an integer".
export async function updateSettings(tenant: Tenant, change: SettingsChange): Promise<CompanySettings> {
  return forTenant(tenant, "write", async (tx) => {
    await tx.query(
      `INSERT INTO company_settings AS s
              (org_id, currency, fiscal_year_start_month, approval_limit, adjust_limit_value, adjust_limit_pct, adjust_limit_units, updated_by)
       VALUES ($1, coalesce($2::char(3), 'USD'), coalesce($3::smallint, 1), coalesce($4::numeric, 2500), coalesce($5::numeric, 500),
               coalesce($6::smallint, 20), coalesce($7::integer, 5), $8)
       ON CONFLICT (org_id) DO UPDATE SET
         currency = coalesce($2::char(3), s.currency),
         fiscal_year_start_month = coalesce($3::smallint, s.fiscal_year_start_month),
         approval_limit = coalesce($4::numeric, s.approval_limit),
         adjust_limit_value = coalesce($5::numeric, s.adjust_limit_value),
         adjust_limit_pct = coalesce($6::smallint, s.adjust_limit_pct),
         adjust_limit_units = coalesce($7::integer, s.adjust_limit_units),
         updated_at = now(),
         updated_by = $8
       WHERE s.org_id = $1`,
      [
        tx.orgId,
        change.currency ?? null,
        change.fiscal_year_start_month ?? null,
        change.approval_limit ?? null,
        change.adjust_limit_value ?? null,
        change.adjust_limit_pct ?? null,
        change.adjust_limit_units ?? null,
        tenant.userId,
      ],
    );
    return readSettings(tx);
  });
}
