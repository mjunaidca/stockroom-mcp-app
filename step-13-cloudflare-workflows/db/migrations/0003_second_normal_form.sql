-- 0003: second normal form (2NF).
--
-- The rule: in a table whose key has several columns, every other column
-- depends on the WHOLE key, not on part of it.
-- The key of staging.order_lines_1nf is (org_id, order_number, product_sku).
-- What breaks it:
--   - order_date, customer_email, customer_name, customer_city depend on
--     order_number alone (an order has one date and one customer, whatever
--     products are on it). They repeat on every line of the order.
--   - product_name, category, category_buyer depend on product_sku alone.
--     They repeat on every line that sells the product, which is how
--     'Basmati Rice 5kg' and 'Basmati Rice 5 kg' both crept in.
--   - quantity and unit_price depend on the whole key (this product, on this
--     order), so they stay on the line.
--
-- The fix: split by what each fact depends on. Moving product facts into one
-- row per SKU forces a decision the flat file never made: which spelling is
-- the product's name. We take the spelling used most often (ties: the latest).
-- The buyer is taken from the latest sale, because the buyer really changed.
CREATE TABLE staging.orders_2nf (
  org_id          text NOT NULL,
  order_number    text NOT NULL,
  order_date      date NOT NULL,
  customer_email  text NOT NULL,
  customer_name   text NOT NULL,
  customer_city   text NOT NULL,
  PRIMARY KEY (org_id, order_number)
);

CREATE TABLE staging.products_2nf (
  org_id          text NOT NULL,
  product_sku     text NOT NULL,
  product_name    text NOT NULL,
  category        text NOT NULL,
  category_buyer  text NOT NULL,
  PRIMARY KEY (org_id, product_sku)
);

CREATE TABLE staging.order_items_2nf (
  org_id        text          NOT NULL,
  order_number  text          NOT NULL,
  product_sku   text          NOT NULL,
  quantity      integer       NOT NULL,
  unit_price    numeric(12,2) NOT NULL,
  PRIMARY KEY (org_id, order_number, product_sku),
  FOREIGN KEY (org_id, order_number) REFERENCES staging.orders_2nf (org_id, order_number),
  FOREIGN KEY (org_id, product_sku) REFERENCES staging.products_2nf (org_id, product_sku)
);

-- Every line of one order carries the same date and customer, so any line
-- will do; DISTINCT ON keeps one per order.
INSERT INTO staging.orders_2nf
SELECT DISTINCT ON (org_id, order_number)
       org_id, order_number, order_date, customer_email, customer_name, customer_city
  FROM staging.order_lines_1nf
 ORDER BY org_id, order_number;

INSERT INTO staging.products_2nf
SELECT names.org_id, names.product_sku, names.product_name, latest.category, latest.category_buyer
  FROM (SELECT DISTINCT ON (org_id, product_sku) org_id, product_sku, product_name
          FROM staging.order_lines_1nf
         GROUP BY org_id, product_sku, product_name
         ORDER BY org_id, product_sku, count(*) DESC, max(order_date) DESC) AS names
  JOIN (SELECT DISTINCT ON (org_id, product_sku) org_id, product_sku, category, category_buyer
          FROM staging.order_lines_1nf
         ORDER BY org_id, product_sku, order_date DESC) AS latest
 USING (org_id, product_sku);

INSERT INTO staging.order_items_2nf
SELECT org_id, order_number, product_sku, quantity, unit_price
  FROM staging.order_lines_1nf;
