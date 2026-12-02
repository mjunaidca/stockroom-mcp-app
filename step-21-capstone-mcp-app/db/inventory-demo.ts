// Step 21: the demo data for Stockroom Inventory's two sample companies.
//
//   Ridgeline Supply        a plumbing and HVAC counter: ~60 products from 6
//                           suppliers, 90 days of till sales on the fast
//                           movers, and purchase orders in every state
//                           (a draft, one waiting for approval, a late one,
//                           a part-delivered one, a closed one).
//   Gulf Coast Pool Supply  a pool shop: ~30 products from 3 suppliers.
//
// Both are on the shared tier. The same code seeds the test database
// (test/inventory/db.ts) and, later, a dev or staging database (db/seed.ts),
// so tests run on the data a demo shows. Everything is deterministic (a fixed
// random seed per company), so a failing test fails the same way every time.
//
// It writes as the OWNER, inside one transaction that names the company, so
// it also works where the owner is held to row-level security (Neon). Stock
// moves only through stock_movements: the trigger builds stock_levels, exactly
// as it will for the app.
import type { Client } from "pg";

export type DemoCompany = "ridgeline" | "gulf";

interface SupplierSeed {
  key: string;
  name: string;
  email: string;
  leadDays: number;
  minOrder: number;
  freeFreightOver: number | null;
  terms: string;
}

// [sku, name, unit, supplier key, unit cost, pack size, stocked, average sold per day (0 = not a till item)]
type ProductSeed = [string, string, string, string, number, number, boolean, number];

const RIDGELINE_SUPPLIERS: SupplierSeed[] = [
  { key: "summit", name: "Summit Pipe & Fitting", email: "orders@summitpipe.example", leadDays: 5, minOrder: 250, freeFreightOver: 1000, terms: "Net 30" },
  { key: "cascade", name: "Cascade HVAC Distributors", email: "sales@cascadehvac.example", leadDays: 10, minOrder: 500, freeFreightOver: 2000, terms: "Net 30" },
  { key: "northgate", name: "Northgate Valve Co.", email: "po@northgatevalve.example", leadDays: 14, minOrder: 300, freeFreightOver: 1500, terms: "Net 45" },
  { key: "ironwood", name: "Ironwood Fasteners", email: "orders@ironwoodfast.example", leadDays: 3, minOrder: 100, freeFreightOver: 400, terms: "Net 15" },
  { key: "bluewater", name: "Bluewater Fixtures", email: "orders@bluewaterfix.example", leadDays: 7, minOrder: 200, freeFreightOver: 800, terms: "Net 30" },
  { key: "prairie", name: "Prairie Heating Parts", email: "counter@prairieheat.example", leadDays: 21, minOrder: 150, freeFreightOver: null, terms: "Prepaid" },
];

const RIDGELINE_PRODUCTS: ProductSeed[] = [
  ["PEX-050-100", 'PEX pipe 1/2" x 100 ft', "roll", "summit", 38.5, 1, true, 1.2],
  ["PEX-075-100", 'PEX pipe 3/4" x 100 ft', "roll", "summit", 62.0, 1, true, 0.6],
  ["PEX-ELB-050", 'PEX elbow 1/2"', "each", "summit", 0.85, 25, true, 6.5],
  ["PEX-ELB-075", 'PEX elbow 3/4"', "each", "summit", 1.35, 25, true, 3.2],
  ["PEX-TEE-050", 'PEX tee 1/2"', "each", "summit", 1.1, 25, true, 4.1],
  ["PEX-TEE-075", 'PEX tee 3/4"', "each", "summit", 1.75, 25, true, 2.0],
  ["CRIMP-050", 'Crimp rings 1/2" (box of 100)', "box", "summit", 14.0, 1, true, 0.5],
  ["CRIMP-075", 'Crimp rings 3/4" (box of 50)', "box", "summit", 12.5, 1, true, 0.3],
  ["CU-PIPE-050", 'Copper pipe type L 1/2" x 10 ft', "each", "summit", 21.0, 10, true, 1.4],
  ["CU-PIPE-075", 'Copper pipe type L 3/4" x 10 ft', "each", "summit", 34.0, 10, true, 0.8],
  ["CU-ELB-050", 'Copper elbow 90 1/2"', "each", "summit", 1.6, 50, true, 5.0],
  ["CU-ELB-075", 'Copper elbow 90 3/4"', "each", "summit", 2.9, 25, true, 2.6],
  ["CU-CPL-050", 'Copper coupling 1/2"', "each", "summit", 0.95, 50, true, 4.4],
  ["PF-CPL-050", 'Push-fit coupling 1/2"', "each", "summit", 6.8, 10, true, 1.9],
  ["PF-CPL-075", 'Push-fit coupling 3/4"', "each", "summit", 9.4, 10, true, 0.9],
  ["PVC-PIPE-200", 'PVC pipe sch 40 2" x 10 ft', "each", "summit", 12.0, 1, true, 1.1],
  ["PVC-ELB-200", 'PVC elbow 2"', "each", "summit", 1.9, 20, true, 3.0],
  ["PVC-TEE-200", 'PVC tee 2"', "each", "summit", 2.6, 20, true, 1.5],
  ["PVC-CEM-8", "PVC cement 8 oz", "each", "ironwood", 7.2, 12, true, 1.8],
  ["PVC-PRM-8", "PVC primer 8 oz", "each", "ironwood", 6.4, 12, true, 1.6],
  ["ABS-PIPE-300", 'ABS pipe 3" x 10 ft', "each", "summit", 24.0, 1, true, 0.4],
  ["ABS-ELB-300", 'ABS elbow 3"', "each", "summit", 4.1, 10, true, 0.9],
  ["BV-050", 'Ball valve full port 1/2"', "each", "northgate", 9.8, 10, true, 1.7],
  ["BV-075", 'Ball valve full port 3/4"', "each", "northgate", 14.5, 10, true, 1.0],
  ["GV-100", 'Gate valve 1"', "each", "northgate", 26.0, 5, true, 0.2],
  ["CV-075", 'Check valve 3/4"', "each", "northgate", 17.5, 5, true, 0.4],
  ["ASV-050-038", 'Angle stop valve 1/2" x 3/8"', "each", "northgate", 7.9, 10, true, 2.4],
  ["HB-050", 'Hose bib 1/2"', "each", "northgate", 11.2, 6, true, 0.5],
  ["BFP-075", 'Backflow preventer 3/4"', "each", "northgate", 138.0, 1, true, 0.1],
  ["TPV-075", 'T&P relief valve 3/4"', "each", "northgate", 19.0, 6, true, 0.5],
  ["PTRAP-150", 'P-trap 1-1/2" PVC', "each", "bluewater", 4.9, 12, true, 1.6],
  ["WAXRING", "Toilet wax ring with flange", "each", "bluewater", 3.4, 24, true, 2.2],
  ["FLAPPER-2", 'Toilet flapper 2"', "each", "bluewater", 5.1, 12, true, 2.7],
  ["FILLVALVE", "Toilet fill valve, universal", "each", "bluewater", 9.6, 12, true, 1.5],
  ["SUPPLY-038-12", 'Faucet supply line 3/8" x 12"', "each", "bluewater", 4.2, 20, true, 3.4],
  ["SUPPLY-038-20", 'Faucet supply line 3/8" x 20"', "each", "bluewater", 5.0, 20, true, 2.1],
  ["TAPE-PTFE", 'PTFE thread tape 1/2" x 520"', "each", "ironwood", 0.9, 50, true, 5.5],
  ["DOPE-4", "Pipe thread sealant 4 oz", "each", "ironwood", 5.6, 12, true, 1.2],
  ["FLUX-2", "Soldering flux paste 2 oz", "each", "ironwood", 4.3, 12, true, 0.8],
  ["SOLDER-1", "Lead-free solder 1 lb", "lb", "ironwood", 29.0, 1, true, 0.4],
  ["ZIPSCREW", 'Zip screws #8 x 1/2" (box of 500)', "box", "ironwood", 18.0, 1, true, 0.3],
  ["FOILTAPE", 'Foil duct tape 2-1/2" x 60 yd', "roll", "ironwood", 11.5, 12, true, 0.9],
  ["WH-ELEM-4500", "Water heater element 4500 W", "each", "prairie", 16.8, 6, true, 0.6],
  ["WH-TSTAT", "Water heater thermostat, upper", "each", "prairie", 22.0, 4, true, 0.3],
  ["WH-ANODE", "Water heater anode rod", "each", "prairie", 27.5, 4, true, 0.2],
  ["EXPTANK-2", "Thermal expansion tank 2 gal", "each", "prairie", 41.0, 2, true, 0.2],
  ["SUMP-033", "Sump pump 1/3 hp", "each", "prairie", 118.0, 1, true, 0.1],
  ["IGN-HSI", "Hot surface igniter, universal", "each", "prairie", 24.0, 5, true, 0.4],
  ["FLAME-SENS", "Flame sensor, universal", "each", "prairie", 12.5, 5, true, 0.5],
  ["FILT-16251", "Furnace filter 16x25x1 MERV 8 (box of 12)", "box", "cascade", 42.0, 1, true, 0.7],
  ["FILT-20251", "Furnace filter 20x25x1 MERV 8 (box of 12)", "box", "cascade", 46.0, 1, true, 0.6],
  ["FILT-16254", "Furnace filter 16x25x4 MERV 11", "each", "cascade", 24.0, 6, true, 0.5],
  ["CAP-355", "Run capacitor 35/5 uF 440 V", "each", "cascade", 9.2, 10, true, 1.1],
  ["CONT-30A", "Contactor 30 A 24 V coil", "each", "cascade", 13.8, 5, true, 0.5],
  ["CONDPUMP", "Condensate pump 120 V", "each", "cascade", 58.0, 2, true, 0.2],
  ["TSTAT-PROG", "Programmable thermostat, 7-day", "each", "cascade", 46.0, 4, true, 0.3],
  ["LINESET-25", 'Refrigerant line set 3/8" x 3/4" x 25 ft', "each", "cascade", 96.0, 1, true, 0.1],
  ["FLEXDUCT-6", 'Insulated flex duct 6" x 25 ft', "each", "cascade", 38.0, 4, true, 0.3],
  ["REG-410", "Floor register 4x10", "each", "cascade", 5.2, 12, true, 0.8],
  ["AUGER-25", "Drain auger 25 ft (special order)", "each", "bluewater", 64.0, 1, false, 0],
  ["MS-COVER", "Mini-split line cover kit (special order)", "each", "cascade", 52.0, 1, false, 0],
  // CLIENT.md acceptance test 1 asks for these by name (Luis at the counter).
  // Last in the list, so the seeded numbers of every product above stay the same.
  ["CFM-14-1075", "Condenser fan motor 1/4 hp 1075 rpm", "each", "cascade", 68.0, 1, true, 0.3],
];

const GULF_SUPPLIERS: SupplierSeed[] = [
  { key: "tidewater", name: "Tidewater Pool Chemicals", email: "orders@tidewaterchem.example", leadDays: 4, minOrder: 300, freeFreightOver: 1200, terms: "Net 30" },
  { key: "seabreeze", name: "Seabreeze Pump & Filter", email: "sales@seabreezepump.example", leadDays: 12, minOrder: 400, freeFreightOver: 2500, terms: "Net 30" },
  { key: "harbor", name: "Harbor Pool Parts", email: "parts@harborpool.example", leadDays: 6, minOrder: 100, freeFreightOver: 500, terms: "Net 15" },
];

const GULF_PRODUCTS: ProductSeed[] = [
  ["CL-TAB-25", 'Chlorine tablets 3" 25 lb', "each", "tidewater", 89.0, 1, true, 1.3],
  ["CL-LIQ-4", "Liquid chlorine 1 gal (case of 4)", "box", "tidewater", 22.0, 1, true, 2.5],
  ["SHOCK-1", "Pool shock 1 lb", "each", "tidewater", 3.9, 24, true, 6.0],
  ["ACID-1", "Muriatic acid 1 gal", "gal", "tidewater", 8.5, 4, true, 1.8],
  ["PH-UP-5", "pH increaser 5 lb", "each", "tidewater", 11.0, 6, true, 0.7],
  ["PH-DOWN-5", "pH decreaser 5 lb", "each", "tidewater", 12.0, 6, true, 0.9],
  ["ALK-12", "Alkalinity increaser 12 lb", "each", "tidewater", 18.0, 4, true, 0.6],
  ["CAL-25", "Calcium hardness increaser 25 lb", "each", "tidewater", 31.0, 2, true, 0.2],
  ["STAB-4", "Stabilizer (cyanuric acid) 4 lb", "each", "tidewater", 21.0, 6, true, 0.5],
  ["ALGAE-QT", "Algaecide 1 qt", "each", "tidewater", 9.5, 12, true, 1.4],
  ["CLAR-QT", "Clarifier 1 qt", "each", "tidewater", 8.0, 12, true, 1.0],
  ["STRIPS-50", "Test strips 6-way (50)", "each", "tidewater", 7.5, 12, true, 1.1],
  ["DPD-R", "DPD reagent refill", "each", "tidewater", 12.0, 6, true, 0.3],
  ["SALT-40", "Pool salt 40 lb", "each", "tidewater", 7.0, 50, true, 2.2],
  ["CART-100", "Filter cartridge 100 sq ft", "each", "seabreeze", 38.0, 2, true, 0.5],
  ["CART-150", "Filter cartridge 150 sq ft", "each", "seabreeze", 52.0, 2, true, 0.3],
  ["DE-25", "Diatomaceous earth 25 lb", "each", "seabreeze", 26.0, 2, true, 0.3],
  ["SAND-50", "Filter sand 50 lb", "each", "seabreeze", 17.0, 10, true, 0.2],
  ["PUMP-150", "Pool pump 1.5 hp", "each", "seabreeze", 410.0, 1, true, 0.05],
  ["MOTOR-150", "Replacement pump motor 1.5 hp", "each", "seabreeze", 245.0, 1, true, 0.05],
  ["SEAL-KIT", "Pump seal and gasket kit", "each", "harbor", 14.0, 6, true, 0.4],
  ["ORING-KIT", "O-ring assortment kit", "each", "harbor", 19.0, 4, true, 0.2],
  ["SKIM-BASKET", "Skimmer basket, universal", "each", "harbor", 9.0, 6, true, 0.6],
  ["PUMP-BASKET", "Pump strainer basket", "each", "harbor", 13.0, 4, true, 0.3],
  ["RAKE-LEAF", "Leaf rake, deep bag", "each", "harbor", 16.0, 6, true, 0.3],
  ["BRUSH-18", 'Wall brush 18"', "each", "harbor", 12.0, 6, true, 0.3],
  ["VAC-HEAD", "Vacuum head, weighted", "each", "harbor", 28.0, 2, true, 0.15],
  ["VAC-HOSE-35", "Vacuum hose 1-1/2\" x 35 ft", "each", "harbor", 42.0, 2, true, 0.15],
  ["POLE-16", "Telescopic pole 8-16 ft", "each", "harbor", 33.0, 2, true, 0.15],
  ["SALT-CELL", "Salt chlorinator cell (special order)", "each", "seabreeze", 620.0, 1, false, 0],
];

const COMPANIES: Record<DemoCompany, { name: string; seed: number; suppliers: SupplierSeed[]; products: ProductSeed[] }> = {
  ridgeline: { name: "Ridgeline Supply", seed: 1517, suppliers: RIDGELINE_SUPPLIERS, products: RIDGELINE_PRODUCTS },
  gulf: { name: "Gulf Coast Pool Supply", seed: 2604, suppliers: GULF_SUPPLIERS, products: GULF_PRODUCTS },
};

export const DEMO_COMPANY_NAMES: Record<DemoCompany, string> = { ridgeline: COMPANIES.ridgeline.name, gulf: COMPANIES.gulf.name };
// The id that seeded rows carry as their creator: the demo itself, not a person.
export const DEMO_USER = "demo-seed";
const DAYS_OF_SALES = 90;

// mulberry32: a tiny seeded random generator, so the demo is the same every run.
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export interface SeedSummary {
  products: number;
  suppliers: number;
  movements: number;
  purchaseOrders: number;
}

// Seeds one company. Call it once per company on an empty company (it does
// not clear old rows). `now` is a parameter so tests can pin the clock.
export async function seedInventory(db: Client, orgId: string, company: DemoCompany, now = new Date()): Promise<SeedSummary> {
  const demo = COMPANIES[company];
  const rand = random(demo.seed);
  await db.query("BEGIN");
  try {
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

    await db.query(
      // A company that already saved its settings keeps them.
      `INSERT INTO company_settings (org_id, updated_by) VALUES ($1, $2) ON CONFLICT (org_id) DO NOTHING`,
      [orgId, DEMO_USER],
    );

    const supplierIds = new Map<string, number>();
    for (const s of demo.suppliers) {
      const { rows } = await db.query<{ supplier_id: number }>(
        `INSERT INTO suppliers (org_id, name, contact_email, lead_time_days, min_order_value, free_freight_over, payment_terms)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING supplier_id`,
        [orgId, s.name, s.email, s.leadDays, s.minOrder, s.freeFreightOver, s.terms],
      );
      supplierIds.set(s.key, rows[0]!.supplier_id);
    }

    let movements = 0;
    const products: { id: number; sku: string; supplierId: number; cost: number; pack: number; perDay: number }[] = [];
    for (const [i, [sku, name, unit, supplierKey, cost, pack, stocked, perDay]] of demo.products.entries()) {
      const supplierId = supplierIds.get(supplierKey)!;
      const { rows } = await db.query<{ product_id: number }>(
        "INSERT INTO products (org_id, sku, name, unit, stocked) VALUES ($1, $2, $3, $4, $5) RETURNING product_id",
        [orgId, sku, name, unit, stocked],
      );
      const id = rows[0]!.product_id;
      await db.query(
        `INSERT INTO supplier_items (org_id, supplier_id, product_id, supplier_sku, unit_cost, pack_size)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [orgId, supplierId, id, `${supplierKey.slice(0, 3).toUpperCase()}-${1000 + i}`, cost, pack],
      );
      // Reorder settings from the sales rate: cover the supplier's lead time
      // plus a week, order about a month (whole packs). Special-order items
      // have none.
      const lead = demo.suppliers.find((s) => s.key === supplierKey)!.leadDays;
      const reorderPoint = stocked ? Math.max(1, Math.ceil(perDay * (lead + 7))) : 0;
      const reorderQty = stocked ? Math.max(pack, Math.ceil((perDay * 30) / pack) * pack) : 0;
      await db.query(
        `INSERT INTO stock_settings (org_id, product_id, reorder_point, reorder_qty, preferred_supplier_id, bin)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [orgId, id, reorderPoint, reorderQty, stocked ? supplierId : null, stocked ? `${String.fromCharCode(65 + (i % 8))}${1 + (i % 5)}-${1 + (i % 3)}` : null],
      );
      products.push({ id, sku, supplierId, cost, pack, perDay });

      if (!stocked) continue;
      // 90 days of till sales, one line per day the item sold.
      const sales: { day: Date; qty: number }[] = [];
      if (perDay > 0) {
        for (let d = DAYS_OF_SALES; d >= 1; d--) {
          // Roughly Poisson-ish: the average, give or take, sometimes nothing.
          const q = Math.round(perDay * (0.2 + rand() * 1.6) + (rand() < 0.15 ? -perDay : 0));
          if (q > 0) sales.push({ day: daysAgo(now, d), qty: q });
        }
      }
      const sold = sales.reduce((n, s) => n + s.qty, 0);
      // Where the shelf ends up today: most items above their reorder point,
      // some at or under it (19 of Ridgeline's 58 with this seed), so a
      // reorder review has real work to do.
      const end = rand() < 0.2 ? Math.floor(rand() * reorderPoint) : reorderPoint + Math.ceil(rand() * Math.max(reorderQty, pack));
      // The opening stock count, the day before the sales history starts.
      const opening = sold + end;
      if (opening > 0) {
        await db.query(
          `INSERT INTO stock_movements (org_id, product_id, kind, qty, source_type, source_ref, user_id, created_at)
           VALUES ($1, $2, 'counted', $3, 'count', 'opening-count', $4, $5)`,
          [orgId, id, opening, DEMO_USER, daysAgo(now, DAYS_OF_SALES + 1)],
        );
        movements++;
      }
      if (sales.length) {
        // One statement per product (unnest), so the seed stays fast.
        await db.query(
          `INSERT INTO stock_movements (org_id, product_id, kind, qty, source_type, source_ref, user_id, created_at)
           SELECT $1, $2, 'sold', -q, 'sales_import', 'till-' || to_char(at, 'YYYY-MM-DD'), $3, at
             FROM unnest($4::int[], $5::timestamptz[]) AS s(q, at)`,
          [orgId, id, DEMO_USER, sales.map((s) => s.qty), sales.map((s) => s.day.toISOString())],
        );
        movements += sales.length;
      }
    }

    // Purchase orders in every state. Each is for one supplier, with lines
    // for that supplier's items.
    const bySupplier = (key: string) => products.filter((p) => p.supplierId === supplierIds.get(key));
    const leadOf = (key: string) => demo.suppliers.find((s) => s.key === key)!.leadDays;
    let purchaseOrders = 0;
    const po = async (
      key: string,
      status: "draft" | "submitted" | "sent" | "partly_received" | "received",
      createdDaysAgo: number,
      lineCount: number,
      receive: "none" | "part" | "all" = "none",
    ) => {
      const supplierId = supplierIds.get(key)!;
      const created = daysAgo(now, createdDaysAgo);
      const approved = status === "draft" || status === "submitted" ? null : DEMO_USER;
      const sent = approved ? daysAgo(now, createdDaysAgo - 1) : null;
      const expected = sent ? isoDay(daysAgo(sent, -leadOf(key))) : null;
      const { rows } = await db.query<{ po_id: number; po_number: string }>(
        `INSERT INTO purchase_orders (org_id, supplier_id, status, created_by, created_at, approved_by, approved_at, sent_at, expected_on, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $5) RETURNING po_id, po_number`,
        [orgId, supplierId, status, DEMO_USER, created, approved, sent, sent, expected],
      );
      const { po_id: poId, po_number: poNumber } = rows[0]!;
      purchaseOrders++;
      const lines = bySupplier(key).filter((p) => p.perDay > 0).slice(0, lineCount);
      for (const p of lines) {
        const qty = Math.max(p.pack, Math.ceil((p.perDay * 30) / p.pack) * p.pack);
        const got = receive === "all" ? qty : receive === "part" ? Math.floor(qty / 2) : 0;
        await db.query(
          `INSERT INTO purchase_order_lines (org_id, po_id, product_id, supplier_id, qty_ordered, qty_received, unit_cost)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [orgId, poId, p.id, supplierId, qty, got, p.cost],
        );
        if (got > 0) {
          await db.query(
            `INSERT INTO stock_movements (org_id, product_id, kind, qty, unit_cost, source_type, source_ref, user_id, created_at)
             VALUES ($1, $2, 'received', $3, $4, 'delivery', $5, $6, $7)`,
            [orgId, p.id, got, p.cost, `${poNumber}/SLIP-${4000 + poId}`, DEMO_USER, daysAgo(now, Math.max(1, createdDaysAgo - leadOf(key)))],
          );
          movements++;
        }
      }
      if (receive !== "none") {
        await db.query(
          `INSERT INTO deliveries (org_id, po_id, slip_number, received_by, received_at, note)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [orgId, poId, `SLIP-${4000 + poId}`, DEMO_USER, daysAgo(now, Math.max(1, createdDaysAgo - leadOf(key))), receive === "part" ? "Rest back-ordered by the supplier." : null],
        );
      }
    };

    if (company === "ridgeline") {
      await po("summit", "received", 40, 4, "all"); // closed and complete
      await po("northgate", "sent", 25, 3); // late: 14-day lead, sent 24 days ago
      await po("cascade", "partly_received", 14, 3, "part"); // half arrived
      await po("prairie", "sent", 30, 2); // very late: Prairie is slow
      await po("ironwood", "sent", 2, 3); // on its way, not late
      await po("bluewater", "submitted", 1, 5); // waiting for a manager
      await po("summit", "draft", 0, 3); // still being built
    } else {
      await po("seabreeze", "sent", 20, 2); // late: 12-day lead
      await po("tidewater", "received", 15, 4, "all");
      await po("harbor", "draft", 0, 2);
    }

    await db.query("COMMIT");
    return { products: products.length, suppliers: demo.suppliers.length, movements, purchaseOrders };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
