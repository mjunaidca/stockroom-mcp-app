-- The three anomalies of the flat spreadsheet (prompt 4), as queries you can
-- run yourself: psql "$DATABASE_URL" -f db/anomalies.sql, or paste them into
-- the Neon SQL Editor. Changes run inside BEGIN ... ROLLBACK, so nothing is kept.
-- Predict each answer before you run it.

-- 1. UPDATE ANOMALY: a fact repeated on many rows drifts apart, because
--    nobody updates every copy. One customer email, two names and two cities:
SELECT customer_email, customer_name, customer_city, count(*) AS rows
  FROM staging.flat_sales
 WHERE customer_email = 'orders@alnoor-mart.pk'
 GROUP BY 1, 2, 3
 ORDER BY rows DESC;

--    And a real change made the same mess: Beverages got a new buyer in
--    September, but only rows typed after that say so.
SELECT category_buyer, min(order_date) AS first_row, max(order_date) AS last_row, count(*) AS rows
  FROM staging.flat_sales
 WHERE category = 'Beverages'
 GROUP BY 1;

-- 2. INSERT ANOMALY: you can't record a fact without inventing others.
--    Stockroom now stocks Green Tea but hasn't sold any. The only place for
--    a product is an order row, so the "insert" makes an order line with no
--    order, no date and no customer, and every sales total now has a hole.
BEGIN;
INSERT INTO staging.flat_sales (org_id, row_no, product_sku, product_name, category, category_buyer, unit_price)
VALUES ('demo-company', 9999, 'TEA-GRN-25', 'Green Tea (25 bags)', 'Beverages', 'Kamran Shah', '380');
SELECT count(*) AS order_lines, count(order_number) AS lines_with_an_order
  FROM staging.flat_sales WHERE org_id = 'demo-company';
ROLLBACK;

-- 3. DELETE ANOMALY: deleting one fact deletes another you wanted to keep.
--    Saffron was sold once (order SO-1117). Cancel that order and the file no
--    longer knows saffron exists, or its price.
BEGIN;
DELETE FROM staging.flat_sales WHERE order_number = 'SO-1117';
SELECT count(*) AS rows_that_know_saffron FROM staging.flat_sales WHERE product_sku LIKE '%SAF-10%';
ROLLBACK;

-- And the 1NF break the later migrations fix first: two products in one cell.
SELECT row_no, order_number, product_sku, quantity, unit_price
  FROM staging.flat_sales
 WHERE product_sku LIKE '%;%';
