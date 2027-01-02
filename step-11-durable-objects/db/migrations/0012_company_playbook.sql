-- 0012: each company's playbook, one row per company: its sales target, its
-- terms for products, and its sign-off steps. The company-playbook skill and
-- two tools show it (src/playbook/).
--
-- The two lists are JSON because they are always read and replaced whole. The
-- server checks every item; the CHECKs here only stop a wrong shape or a huge list.

CREATE TABLE sales.company_playbooks (
  org_id               text          PRIMARY KEY CHECK (org_id <> ''),
  monthly_sales_target numeric(14,2) CHECK (monthly_sales_target > 0), -- in the company's currency
  product_terms        jsonb         NOT NULL DEFAULT '[]'             -- [{"product": "...", "term": "..."}]
    CHECK (CASE WHEN jsonb_typeof(product_terms) = 'array' THEN jsonb_array_length(product_terms) <= 20 ELSE false END),
  sign_off_steps       jsonb         NOT NULL DEFAULT '[]'             -- ["...", "..."], in order
    CHECK (CASE WHEN jsonb_typeof(sign_off_steps) = 'array' THEN jsonb_array_length(sign_off_steps) <= 10 ELSE false END),
  updated_at           timestamptz   NOT NULL DEFAULT now()
);

-- The same lines every business table needs (see 0008).
ALTER TABLE sales.company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON sales.company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON sales.company_playbooks FROM PUBLIC, CURRENT_USER, stockroom_connector;

-- No DELETE: an admin clears a playbook by saving empty values.
GRANT SELECT, INSERT, UPDATE ON sales.company_playbooks TO stockroom_connector;
