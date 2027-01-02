-- 0013: which draft an order came from, so one draft can become only one order.
--
-- A draft is kept outside this database (src/state/user-state.ts). When
-- submit_draft loses its connection, nobody knows whether the order was saved.
-- With the draft's ID on the order, submitting again finds it instead of making
-- a second one.
--
-- NULL for an order that didn't come from a draft. UNIQUE allows many NULLs, and
-- it starts with the company, as every key does (see 0005). The table's row-level
-- security (0008) and the connector's rights (0006) cover the new column too.
ALTER TABLE sales.orders ADD COLUMN draft_id uuid;
ALTER TABLE sales.orders ADD CONSTRAINT orders_one_per_draft UNIQUE (org_id, draft_id);
