// Each company's own settings (book lesson 19.11): stored in the company's
// sales database under row-level security, cached in Workers KV.
//
// The cache key is built only by tenantKey(ctx, "settings"), so it is
// "org:<orgId>:settings" and two companies can never share an entry.
// The cache is deleted on every update. KV is eventually consistent: another
// Cloudflare location may still serve the old value for up to about a minute,
// which is fine for settings (book: KV is for data that may be a minute stale)
// and is why nothing security-relevant (roles, membership) is ever cached here.
import { env } from "cloudflare:workers";
import { forTenant, type TenantRoute } from "./db";
import { tenantKey, type TenantContext } from "./tenant";

export interface CompanySettings {
  currency: string;
  fiscalYearStartMonth: number;
  largeOrderThreshold: number | null;
  // True when the company has never saved settings and these are the defaults.
  isDefault: boolean;
  updatedAt: string | null;
}

export const DEFAULT_SETTINGS: CompanySettings = {
  currency: "PKR",
  fiscalYearStartMonth: 7,
  largeOrderThreshold: null,
  isDefault: true,
  updatedAt: null,
};

// How long a cached copy may live even if no update clears it.
//
// Review fix (step 20, since step 07): this was 300 s while the header said
// "about a minute". The update deletes the cache, but a read that fetched
// the OLD row just before the update committed can put it back afterwards,
// and that stale copy then lived for the whole TTL. 60 s is the shortest
// TTL Workers KV allows, so the worst case is now what the header promises:
// about a minute (KV's own spread between locations is about that too).
export const CACHE_TTL_SECONDS = 60;

type Tenant = TenantRoute & Pick<TenantContext, "userId">;

const cacheKey = (tenant: Pick<TenantContext, "orgId">) => tenantKey(tenant, "settings");

export async function getSettings(tenant: Tenant): Promise<{ settings: CompanySettings; cached: boolean }> {
  const hit = await env.SETTINGS_CACHE.get<CompanySettings>(cacheKey(tenant), "json");
  if (hit) return { settings: hit, cached: true };
  const settings = await forTenant(tenant, "read", async (db) => {
    const [row] = await db.query<{ currency: string; fy: number; threshold: number | null; updated_at: string }>(
      `SELECT currency, fiscal_year_start_month AS fy, large_order_threshold::float8 AS threshold,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
         FROM company_settings WHERE org_id = $1`,
      [db.orgId],
    );
    return row
      ? { currency: row.currency, fiscalYearStartMonth: row.fy, largeOrderThreshold: row.threshold, isDefault: false, updatedAt: row.updated_at }
      : DEFAULT_SETTINGS;
  });
  await env.SETTINGS_CACHE.put(cacheKey(tenant), JSON.stringify(settings), { expirationTtl: CACHE_TTL_SECONDS });
  return { settings, cached: false };
}

export interface SettingsChange {
  currency?: string;
  fiscal_year_start_month?: number;
  // null clears the threshold.
  large_order_threshold?: number | null;
}

// Upserts only the fields given (a field left out keeps its value, or its
// default on the first save), then clears the cache.
export async function updateSettings(tenant: Tenant, change: SettingsChange): Promise<CompanySettings> {
  await forTenant(tenant, "write", (db) =>
    db.query(
      `INSERT INTO company_settings AS s (org_id, currency, fiscal_year_start_month, large_order_threshold, updated_by)
       VALUES ($1, coalesce($2, 'PKR'), coalesce($3, 7), CASE WHEN $4 THEN $5::numeric END, $6)
       ON CONFLICT (org_id) DO UPDATE SET
         currency = coalesce($2, s.currency),
         fiscal_year_start_month = coalesce($3, s.fiscal_year_start_month),
         large_order_threshold = CASE WHEN $4 THEN $5::numeric ELSE s.large_order_threshold END,
         updated_at = now(),
         updated_by = $6
       WHERE s.org_id = $1`,
      [
        db.orgId,
        change.currency ?? null,
        change.fiscal_year_start_month ?? null,
        // $4 says whether the threshold was given at all, so null can mean
        // "clear it" while undefined means "leave it".
        change.large_order_threshold !== undefined,
        change.large_order_threshold ?? null,
        tenant.userId,
      ],
    ),
  );
  await env.SETTINGS_CACHE.delete(cacheKey(tenant));
  return (await getSettings(tenant)).settings;
}
