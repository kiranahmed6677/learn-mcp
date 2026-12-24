-- 0009: each company's own settings, one row per company.
--
-- A setting is NULL until an admin sets it. The server says "not set" then and
-- never guesses, because a wrong currency is worse than a missing one.

CREATE TABLE sales.company_settings (
  org_id                  text          PRIMARY KEY CHECK (org_id <> ''),
  currency                text          CHECK (currency ~ '^[A-Z]{3}$'), -- ISO 4217, such as PKR
  fiscal_year_start_month smallint      CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14,2) CHECK (sales_threshold > 0),     -- monthly sales total worth an alert
  updated_at              timestamptz   NOT NULL DEFAULT now()
);

-- The same lines every business table needs (see 0008).
ALTER TABLE sales.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON sales.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON sales.company_settings FROM PUBLIC, CURRENT_USER, stockroom_connector;

-- No DELETE: no tool needs it.
GRANT SELECT, INSERT, UPDATE ON sales.company_settings TO stockroom_connector;
