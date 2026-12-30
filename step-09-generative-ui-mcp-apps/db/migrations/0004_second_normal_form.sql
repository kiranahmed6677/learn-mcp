-- 0004: second normal form (2NF).
--
-- The rule: in a table whose key has several columns, every other column must
-- depend on the whole key, not just part of it.
--
-- What breaks it in staging.order_lines_1nf: the key is
-- (org_id, order_id, line_no), but order_date, customer_name, customer_email
-- and customer_city depend only on (org_id, order_id), which is part of the key.
-- So an order with three lines stores its date and customer three times, and
-- the copies can disagree (some of Bilal Traders' orders show two cities on
-- different lines of the same order).
--
-- The fix: the facts about the order move to staging.orders_2nf, one row per
-- order, keyed by (org_id, order_id). The lines keep only what depends on the
-- whole key: which product, its price and how many. Where an order's lines
-- disagreed, we keep the first line's values.
--
-- Still wrong after 2NF: an order still repeats its customer's name and city,
-- and a line still repeats its product's category and price. Those depend on
-- the customer and the product, not on the key: 3NF fixes that.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_id       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.order_lines_2nf (
  org_id           text          NOT NULL,
  order_id         text          NOT NULL,
  line_no          integer       NOT NULL,
  product_name     text          NOT NULL,
  product_category text          NOT NULL,
  unit_price       numeric(10,2) NOT NULL,
  quantity         integer       NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no),
  -- Every line belongs to an order of the same company.
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id)
);

INSERT INTO staging.orders_2nf
SELECT DISTINCT ON (org_id, order_id)
       org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.order_lines_1nf
ORDER BY org_id, order_id, line_no;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_id, line_no, product_name, product_category, unit_price, quantity
FROM staging.order_lines_1nf;
