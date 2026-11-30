// Writes db/migrations/0001_staging_flat_sales.sql: a year of sales for the
// demo company, shaped like the spreadsheet a distributor really sends you.
// One row per order line, the customer's and product's details repeated on
// every row, everything stored as text, and a few deliberate mess-ups that
// the later migrations (and compare_designs) point at.
//
// It is deterministic (a fixed random seed), so running it again writes the
// same file. Run it only to change the sample data, BEFORE 0001 is applied
// anywhere you care about:  node db/generate-flat-sales.ts
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEMO_ORG_ID } from "./demo.ts";

// A tiny seeded random number generator (mulberry32), so the data is the same
// every run. Math.random() would give a different file each time.
let seed = 20261128;
function random(): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
const between = (low: number, high: number) => low + Math.floor(random() * (high - low + 1));

interface Category {
  name: string;
  buyer: string;
}
const categories = {
  rice: { name: "Rice & Grains", buyer: "Sana Iqbal" },
  oil: { name: "Cooking Oil & Ghee", buyer: "Bilal Ahmed" },
  drinks: { name: "Beverages", buyer: "Hira Malik" },
  spices: { name: "Spices", buyer: "Usman Tariq" },
  home: { name: "Household", buyer: "Ayesha Raza" },
} satisfies Record<string, Category>;
// Mess-up: Beverages got a new buyer in September. In the flat file, the old
// rows still say Hira and the new ones say Kamran (an update anomaly).
const NEW_BEVERAGES_BUYER = "Kamran Shah";
const BUYER_CHANGE_DATE = "2026-09-01";

interface Product {
  sku: string;
  name: string;
  category: Category;
  price: number; // PKR per pack
}
const products: Product[] = [
  { sku: "RICE-BAS-5", name: "Basmati Rice 5kg", category: categories.rice, price: 2150 },
  { sku: "RICE-SEL-10", name: "Sella Rice 10kg", category: categories.rice, price: 3600 },
  { sku: "ATTA-10", name: "Chakki Atta 10kg", category: categories.rice, price: 1450 },
  { sku: "DAAL-MSR-1", name: "Masoor Daal 1kg", category: categories.rice, price: 420 },
  { sku: "OIL-CAN-5", name: "Canola Oil 5L", category: categories.oil, price: 2450 },
  { sku: "GHEE-BAN-1", name: "Banaspati Ghee 1kg", category: categories.oil, price: 610 },
  { sku: "OIL-SUN-3", name: "Sunflower Oil 3L", category: categories.oil, price: 1580 },
  { sku: "TEA-BLK-950", name: "Black Tea 950g", category: categories.drinks, price: 1690 },
  { sku: "JUICE-MNG-1", name: "Mango Juice 1L (12 pack)", category: categories.drinks, price: 2280 },
  { sku: "WATER-15", name: "Mineral Water 1.5L (6 pack)", category: categories.drinks, price: 540 },
  { sku: "SPC-RED-200", name: "Red Chilli Powder 200g", category: categories.spices, price: 330 },
  { sku: "SPC-HLD-200", name: "Turmeric Powder 200g", category: categories.spices, price: 290 },
  { sku: "SPC-BIR-50", name: "Biryani Masala 50g (12 pack)", category: categories.spices, price: 1150 },
  { sku: "SAF-10", name: "Saffron 10g", category: categories.spices, price: 9800 },
  { sku: "SOAP-BAR-6", name: "Bath Soap (6 pack)", category: categories.home, price: 780 },
  { sku: "DET-2KG", name: "Washing Powder 2kg", category: categories.home, price: 990 },
  { sku: "DISH-LIQ-1", name: "Dishwash Liquid 1L", category: categories.home, price: 470 },
];
// Mess-up: Canola oil went up on 1 June. This one is NOT a mistake: an order
// must keep the price it was sold at (the copy we keep on purpose).
const OIL_PRICE_CHANGE_DATE = "2026-06-01";
const OIL_NEW_PRICE = 2690;
// Saffron is sold exactly once, so deleting that one order would also delete
// the only record that saffron exists (a delete anomaly).
const ONCE_ONLY_SKU = "SAF-10";

interface Customer {
  email: string;
  name: string;
  city: string;
  weight: number; // how often they order, relative to others
}
const customers: Customer[] = [
  { email: "orders@alnoor-mart.pk", name: "Al-Noor Mart", city: "Karachi", weight: 6 },
  { email: "purchase@lahorefresh.pk", name: "Lahore Fresh", city: "Lahore", weight: 5 },
  { email: "buying@capitalstores.pk", name: "Capital Stores", city: "Islamabad", weight: 4 },
  { email: "info@mehrangrocers.pk", name: "Mehran Grocers", city: "Hyderabad", weight: 3 },
  { email: "orders@faisalfoods.pk", name: "Faisal Foods", city: "Faisalabad", weight: 3 },
  { email: "store@multanmart.pk", name: "Multan Mart", city: "Multan", weight: 2 },
  { email: "sales@khybertraders.pk", name: "Khyber Traders", city: "Peshawar", weight: 2 },
  { email: "orders@pindicash.pk", name: "Pindi Cash & Carry", city: "Rawalpindi", weight: 3 },
  { email: "hello@sialkotsuper.pk", name: "Sialkot Super Store", city: "Sialkot", weight: 2 },
  { email: "orders@clifton-deli.pk", name: "Clifton Deli", city: "Karachi", weight: 2 },
  { email: "admin@gulberggrocery.pk", name: "Gulberg Grocery", city: "Lahore", weight: 2 },
  { email: "orders@f7market.pk", name: "F-7 Market", city: "Islamabad", weight: 1 },
  { email: "orders@saddar-wholesale.pk", name: "Saddar Wholesale", city: "Karachi", weight: 3 },
  { email: "contact@bahria-basket.pk", name: "Bahria Basket", city: "Rawalpindi", weight: 1 },
  { email: "orders@chenab-kiryana.pk", name: "Chenab Kiryana", city: "Faisalabad", weight: 1 },
];
// Quetta Corner Store orders once: delete that order and the customer is gone.
const onceOnlyCustomer: Customer = {
  email: "quettacorner@gmail.com",
  name: "Quetta Corner Store",
  city: "Quetta",
  weight: 0,
};

// The flat row, exactly as the spreadsheet has it: every value is text.
interface FlatRow {
  orderNumber: string;
  orderDate: string;
  customerName: string;
  customerEmail: string;
  customerCity: string;
  productSku: string;
  productName: string;
  category: string;
  categoryBuyer: string;
  unitPrice: string;
  quantity: string;
}

function priceOn(product: Product, date: string): number {
  return product.sku === "OIL-CAN-5" && date >= OIL_PRICE_CHANGE_DATE ? OIL_NEW_PRICE : product.price;
}
function buyerOn(category: Category, date: string): string {
  return category === categories.drinks && date >= BUYER_CHANGE_DATE ? NEW_BEVERAGES_BUYER : category.buyer;
}

const rows: FlatRow[] = [];
const weighted = customers.flatMap((customer) => Array.from({ length: customer.weight }, () => customer));
const sellable = products.filter((product) => product.sku !== ONCE_ONLY_SKU);
let orderNo = 1001;
let multiCellOrders = 0;

// A year of orders: 1 Dec 2025 to 27 Nov 2026, about three a week.
for (let day = new Date("2025-12-01T00:00:00Z"); day <= new Date("2026-11-27T00:00:00Z"); day.setUTCDate(day.getUTCDate() + 1)) {
  const date = day.toISOString().slice(0, 10);
  const ordersToday = random() < 0.35 ? between(1, 2) : 0;
  for (let n = 0; n < ordersToday; n++) {
    const customer = pick(weighted);
    const orderNumber = `SO-${orderNo++}`;
    // Mess-ups in the customer columns, typed by hand on some rows:
    // a second spelling of Al-Noor's name, Al-Noor's city typed as the
    // delivery branch, and a typo in Lahore.
    let name = customer.name;
    let city = customer.city;
    if (customer.name === "Al-Noor Mart" && random() < 0.25) name = "Al Noor Mart";
    if (customer.name === "Al-Noor Mart" && random() < 0.2) city = "Hyderabad";
    if (customer.name === "Lahore Fresh" && random() < 0.08) city = "Lahroe";

    const lineCount = between(1, 3);
    const chosen = new Set<Product>();
    while (chosen.size < lineCount) chosen.add(pick(sellable));
    const lines = [...chosen].map((product) => ({ product, quantity: between(2, 40) }));

    const base = { orderNumber, orderDate: date, customerName: name, customerEmail: customer.email, customerCity: city };
    // Mess-up (breaks 1NF): on a handful of orders the rep typed two products
    // into one row, separated by "; ", instead of one row per product.
    if (lines.length >= 2 && multiCellOrders < 6 && random() < 0.08) {
      multiCellOrders++;
      const [a, b] = [lines[0]!, lines[1]!];
      rows.push({
        ...base,
        productSku: `${a.product.sku}; ${b.product.sku}`,
        productName: `${a.product.name}; ${b.product.name}`,
        category: `${a.product.category.name}; ${b.product.category.name}`,
        categoryBuyer: `${buyerOn(a.product.category, date)}; ${buyerOn(b.product.category, date)}`,
        unitPrice: `${priceOn(a.product, date)}; ${priceOn(b.product, date)}`,
        quantity: `${a.quantity}; ${b.quantity}`,
      });
      lines.splice(0, 2);
    }
    for (const { product, quantity } of lines) {
      // Mess-up: Basmati is sometimes typed "5 kg" with a space.
      const productName = product.sku === "RICE-BAS-5" && random() < 0.3 ? "Basmati Rice 5 kg" : product.name;
      rows.push({
        ...base,
        productSku: product.sku,
        productName,
        category: product.category.name,
        categoryBuyer: buyerOn(product.category, date),
        unitPrice: String(priceOn(product, date)),
        quantity: String(quantity),
      });
    }
  }
}

// The two one-off orders that make the delete anomaly visible.
const saffron = products.find((product) => product.sku === ONCE_ONLY_SKU)!;
for (const [orderNumber, date, customer, product, quantity] of [
  [`SO-${orderNo++}`, "2026-03-14", onceOnlyCustomer, products[0]!, 5],
  [`SO-${orderNo++}`, "2026-07-22", customers[2]!, saffron, 3],
] as const) {
  rows.push({
    orderNumber,
    orderDate: date,
    customerName: customer.name,
    customerEmail: customer.email,
    customerCity: customer.city,
    productSku: product.sku,
    productName: product.name,
    category: product.category.name,
    categoryBuyer: buyerOn(product.category, date),
    unitPrice: String(priceOn(product, date)),
    quantity: String(quantity),
  });
}
rows.sort((x, y) => x.orderDate.localeCompare(y.orderDate) || x.orderNumber.localeCompare(y.orderNumber));
// Number the orders in date order, as a real system would (the two one-off
// orders above were added last, so they get their place here).
const renumber = new Map<string, string>();
for (const row of rows) {
  if (!renumber.has(row.orderNumber)) renumber.set(row.orderNumber, `SO-${1001 + renumber.size}`);
  row.orderNumber = renumber.get(row.orderNumber)!;
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;
const values = rows
  .map((row, index) =>
    `(${quote(DEMO_ORG_ID)}, ${index + 1}, ${[
      row.orderNumber,
      row.orderDate,
      row.customerName,
      row.customerEmail,
      row.customerCity,
      row.productSku,
      row.productName,
      row.category,
      row.categoryBuyer,
      row.unitPrice,
      row.quantity,
    ]
      .map(quote)
      .join(", ")})`,
  )
  .join(",\n");

const sql = `-- 0001: the flat sales spreadsheet, loaded as it arrived.
-- Generated by db/generate-flat-sales.ts (do not edit by hand).
--
-- One row per order line. The customer's name, email and city and the
-- product's name, category, category buyer and price repeat on every row,
-- and every column is text, because that is what a spreadsheet export gives
-- you. A few rows hold two products in one cell ("A; B"). Later migrations
-- (0002 to 0004) take this to first, second and third normal form.
--
-- staging is a separate schema (a folder of tables) for raw imports, so the
-- mess never mixes with the clean tables in public.
CREATE SCHEMA staging;

CREATE TABLE staging.flat_sales (
  org_id          text NOT NULL,        -- which company sent this file
  row_no          integer NOT NULL,     -- the spreadsheet's row number
  order_number    text,
  order_date      text,
  customer_name   text,
  customer_email  text,
  customer_city   text,
  product_sku     text,
  product_name    text,
  category        text,
  category_buyer  text,
  unit_price      text,
  quantity        text,
  -- Row numbers restart in every company's file, so the company is part of the key.
  PRIMARY KEY (org_id, row_no)
);

INSERT INTO staging.flat_sales
  (org_id, row_no, order_number, order_date, customer_name, customer_email, customer_city,
   product_sku, product_name, category, category_buyer, unit_price, quantity)
VALUES
${values};
`;

await writeFile(join(import.meta.dirname, "migrations", "0001_staging_flat_sales.sql"), sql);
console.log(`wrote ${rows.length} rows (${orderNo - 1001} orders, ${multiCellOrders} with two products in one row)`);
