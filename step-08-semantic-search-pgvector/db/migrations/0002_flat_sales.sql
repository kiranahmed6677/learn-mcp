-- 0002: the flat sales spreadsheet, loaded as it arrives.
--
-- One row per order line, for a year of sales (December 2025 to November 2026)
-- by Stockroom's demo company. Every row repeats the customer's name, email and
-- city and the product's name, category and price, exactly like a spreadsheet
-- export. That repetition is what causes the update, insert and delete
-- anomalies that 3NF removes in the next migrations.
--
-- Raw on purpose:
-- - unit_price and quantity are text, because a few cells hold several values
--   ("12.50; 9.75"), which breaks first normal form (1NF).
-- - Bilal Traders moved from Lahore to Islamabad, but only some of its rows
--   were updated, so the sheet now gives it two cities.
-- - The Thermal Label Printer was sold exactly once.
--
-- org_id: every business row belongs to a company (the tenant from step 4).
-- 'org_demo_stockroom' is the demo company; a seed script copies its data into
-- your own company later.
-- The data is generated with plain arithmetic, not random(), so every branch
-- gets exactly the same rows.

CREATE TABLE staging.flat_sales (
  org_id           text    NOT NULL,
  order_id         text    NOT NULL,
  line_no          integer NOT NULL,
  order_date       date    NOT NULL,
  customer_name    text    NOT NULL,
  customer_email   text    NOT NULL,
  customer_city    text    NOT NULL,
  product_name     text    NOT NULL,
  product_category text    NOT NULL,
  unit_price       text    NOT NULL,
  quantity         text    NOT NULL,
  PRIMARY KEY (org_id, order_id, line_no)
);

WITH customers (c, name, email, city) AS (
  VALUES
    (0, 'Al-Noor Mart',         'orders@alnoor-mart.example',      'Karachi'),
    (1, 'Crescent Grocers',     'buying@crescent-grocers.example', 'Lahore'),
    (2, 'Bilal Traders',        'accounts@bilal-traders.example',  'Islamabad'),
    (3, 'Green Valley Store',   'hello@greenvalley.example',       'Peshawar'),
    (4, 'City Cash & Carry',    'purchasing@citycc.example',       'Faisalabad'),
    (5, 'Sunrise Superstore',   'orders@sunrise-super.example',    'Multan'),
    (6, 'Hilltop Mart',         'store@hilltop-mart.example',      'Rawalpindi'),
    (7, 'Riverside Retail',     'ops@riverside-retail.example',    'Hyderabad')
),
products (p, name, category, price) AS (
  VALUES
    (0,  'Basmati Rice 5kg',        'Groceries',     12.50),
    (1,  'Cooking Oil 3L',          'Groceries',      9.75),
    (2,  'Black Tea 900g',          'Beverages',      6.40),
    (3,  'Mineral Water 24-pack',   'Beverages',      5.20),
    (4,  'Laundry Detergent 2kg',   'Household',      7.90),
    (5,  'Dishwashing Liquid 1L',   'Household',      3.25),
    (6,  'Toilet Paper 12-roll',    'Household',      6.80),
    (7,  'Sugar 5kg',               'Groceries',      5.60),
    (8,  'Instant Noodles 30-pack', 'Groceries',      8.10),
    (9,  'Hand Soap 6-pack',        'Personal Care',  4.50),
    (10, 'Toothpaste 3-pack',       'Personal Care',  3.95)
),
-- 300 orders spread evenly over 364 days, each with 1 to 3 lines.
orders AS (
  SELECT n,
         'SO-' || (1000 + n)                    AS order_id,
         DATE '2025-12-01' + ((n - 1) * 364) / 300 AS order_date,
         (n * 7 + n / 5) % 8                    AS c,
         1 + (n * 13) % 3                       AS line_count
  FROM generate_series(1, 300) AS n
),
lines AS (
  SELECT o.*, l AS line_no,
         (o.n * 5 + l * 7) % 11 AS p,       -- three different products per order
         1 + (o.n + l * 3) % 6  AS qty
  FROM orders o, generate_series(1, o.line_count) AS l
)
INSERT INTO staging.flat_sales
SELECT 'org_demo_stockroom', order_id, line_no, order_date,
       cu.name, cu.email,
       -- The half-finished move: about half of Bilal Traders' rows still say Lahore.
       CASE WHEN cu.c = 2 AND (n + line_no) % 2 = 0 THEN 'Lahore' ELSE cu.city END,
       pr.name, pr.category, to_char(pr.price, 'FM9990.00'), qty::text
FROM lines
JOIN customers cu USING (c)
JOIN products pr USING (p);

-- The only sale of the Thermal Label Printer.
INSERT INTO staging.flat_sales VALUES
  ('org_demo_stockroom', 'SO-1301', 1, DATE '2026-03-14', 'Al-Noor Mart', 'orders@alnoor-mart.example', 'Karachi',
   'Thermal Label Printer', 'Equipment', '89.00', '1');

-- Several products squeezed into one cell (a 1NF violation).
INSERT INTO staging.flat_sales VALUES
  ('org_demo_stockroom', 'SO-1302', 1, DATE '2026-04-02', 'Crescent Grocers', 'buying@crescent-grocers.example', 'Lahore',
   'Basmati Rice 5kg; Cooking Oil 3L', 'Groceries; Groceries', '12.50; 9.75', '4; 2'),
  ('org_demo_stockroom', 'SO-1303', 1, DATE '2026-06-19', 'Sunrise Superstore', 'orders@sunrise-super.example', 'Multan',
   'Black Tea 900g; Sugar 5kg; Mineral Water 24-pack', 'Beverages; Groceries; Beverages', '6.40; 5.60; 5.20', '3; 2; 5'),
  ('org_demo_stockroom', 'SO-1304', 1, DATE '2026-08-07', 'Hilltop Mart', 'store@hilltop-mart.example', 'Rawalpindi',
   'Hand Soap 6-pack; Toothpaste 3-pack', 'Personal Care; Personal Care', '4.50; 3.95', '6; 6'),
  ('org_demo_stockroom', 'SO-1305', 1, DATE '2026-10-23', 'Riverside Retail', 'ops@riverside-retail.example', 'Hyderabad',
   'Laundry Detergent 2kg; Dishwashing Liquid 1L', 'Household; Household', '7.90; 3.25', '2; 4');
