-- 0002: first normal form (1NF).
--
-- The rule: every cell holds ONE value, and there are no repeating groups.
-- What breaks it in staging.flat_sales: six rows hold two products in one
-- cell, such as product_sku = 'DAAL-MSR-1; SPC-HLD-200' with quantity
-- '32; 9'. You can't total, filter or join on a cell that holds a list.
--
-- The fix: one row per product per order. Each "A; B" row becomes two rows,
-- the n-th value of every list going together (unnest with several arrays
-- walks them side by side). Values also get real types here (a date, a
-- number, an integer), because a cell with one value can have a type.
--
-- The key: an order line is identified by (order_number, product_sku), plus
-- org_id because the file belongs to a company.
CREATE TABLE staging.order_lines_1nf (
  org_id          text          NOT NULL,
  order_number    text          NOT NULL,
  order_date      date          NOT NULL,
  customer_email  text          NOT NULL,
  customer_name   text          NOT NULL,
  customer_city   text          NOT NULL,
  product_sku     text          NOT NULL,
  product_name    text          NOT NULL,
  category        text          NOT NULL,
  category_buyer  text          NOT NULL,
  unit_price      numeric(12,2) NOT NULL,
  quantity        integer       NOT NULL,
  PRIMARY KEY (org_id, order_number, product_sku)
);

INSERT INTO staging.order_lines_1nf
SELECT f.org_id,
       f.order_number,
       f.order_date::date,
       lower(trim(f.customer_email)),
       trim(f.customer_name),
       trim(f.customer_city),
       trim(line.sku),
       trim(line.name),
       trim(line.category),
       trim(line.buyer),
       trim(line.price)::numeric(12,2),
       trim(line.qty)::integer
  FROM staging.flat_sales AS f
 CROSS JOIN LATERAL unnest(
         string_to_array(f.product_sku, ';'),
         string_to_array(f.product_name, ';'),
         string_to_array(f.category, ';'),
         string_to_array(f.category_buyer, ';'),
         string_to_array(f.unit_price, ';'),
         string_to_array(f.quantity, ';')
       ) AS line (sku, name, category, buyer, price, qty);
