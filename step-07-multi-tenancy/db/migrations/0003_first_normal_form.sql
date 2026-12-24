-- 0003: first normal form (1NF).
--
-- The rule: every cell holds one value, with no lists and no repeating groups.
--
-- What breaks it in staging.flat_sales: four rows (orders SO-1302 to SO-1305)
-- pack several products into one row, so product_name, product_category,
-- unit_price and quantity each hold a list such as '12.50; 9.75'. You can't
-- add up a price like that, or ask "who bought Sugar 5kg?" with a plain WHERE.
--
-- The fix: one row per product. Each packed row is split into one line per
-- item (the lists are matched up by position), and the order's lines are
-- renumbered 1, 2, 3. Now each cell holds one value, so the price and quantity
-- can be real numbers instead of text.
--
-- Still wrong after 1NF: every line repeats the order's date and customer and
-- the product's details. 2NF and 3NF fix that.

CREATE TABLE staging.order_lines_1nf (
  org_id           text          NOT NULL,
  order_id         text          NOT NULL,
  line_no          integer       NOT NULL,
  order_date       date          NOT NULL,
  customer_name    text          NOT NULL,
  customer_email   text          NOT NULL,
  customer_city    text          NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL,
  quantity         integer       NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no)
);

INSERT INTO staging.order_lines_1nf
SELECT f.org_id,
       f.order_id,
       -- Renumber the lines, keeping the split items in their original order.
       row_number() OVER (PARTITION BY f.org_id, f.order_id ORDER BY f.line_no, item.k)::integer,
       f.order_date,
       f.customer_name,
       f.customer_email,
       f.customer_city,
       item.product_name,
       item.category,
       item.unit_price::numeric(10,2),
       item.quantity::integer
FROM staging.flat_sales f
-- unnest with several arrays walks them side by side: the first name with the
-- first price, and so on. A one-value cell is simply a one-item list. If the
-- lists ever had different lengths, the missing values would be NULL and the
-- NOT NULL constraints above would stop the migration.
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, '; '),
  string_to_array(f.product_category, '; '),
  string_to_array(f.unit_price, '; '),
  string_to_array(f.quantity, '; ')
) WITH ORDINALITY AS item (product_name, category, unit_price, quantity, k);
