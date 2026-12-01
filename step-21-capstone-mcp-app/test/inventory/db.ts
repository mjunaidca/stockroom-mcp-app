// Step 21: test helpers for Stockroom Inventory's data.
//   - withInvDb / asInvConnector: the owner and the connector (test/db.ts);
//   - inventoryRoute: what the app uses, the real forTenant, as the connector
//     role under row-level security, on the shared tier;
//   - seedDemo: one of the two demo companies (db/inventory-demo.ts).
import type { TenantRoute } from "../../src/platform/db";
import { seedInventory, type DemoCompany } from "../../db/inventory-demo";
import { asConnector, withTestDb } from "../db";

export const withInvDb = withTestDb;
export const asInvConnector = asConnector;

export const inventoryRoute = (orgId: string): TenantRoute => ({ orgId, tier: "shared" });

// A fresh company id per test file, so files never see each other's rows.
export const newOrgId = (label: string) => `org_${label}_${crypto.randomUUID().slice(0, 8)}`;

export const seedDemo = (orgId: string, company: DemoCompany, now?: Date) => withTestDb((db) => seedInventory(db, orgId, company, now));
