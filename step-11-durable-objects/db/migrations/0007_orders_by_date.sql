-- 0007: an index for list_orders, which shows one company's orders newest first.
--
-- Its columns are in the order the tool filters and sorts: the company, then
-- the date, then the order id (which decides between orders of the same day).
-- Postgres can then start reading at the page it needs and stop after one page,
-- instead of sorting all of the company's orders for every page.
CREATE INDEX orders_by_date ON sales.orders (org_id, order_date DESC, order_id DESC);
