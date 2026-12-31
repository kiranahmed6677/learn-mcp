-- 0010: search by meaning: each company's policies, and product descriptions.
--
-- An embedding is a list of 1,024 numbers that stands for a text's meaning.
-- pgvector stores it in a vector(1024) column and finds the nearest ones. The
-- length must match the model (bge-m3): Postgres refuses any other length.
--
-- The embedding is on the same row as its company and its text. In a table of
-- its own, a search could pick the nearest rows of every company first and only
-- then drop the others, and so return too few (book lesson 19.14).

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE TABLE sales.policy_documents (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  -- The file name, such as returns.md, because a citation shows it to people.
  document_id text        NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,95}\.md$'),
  title       text        NOT NULL CHECK (btrim(title) <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule, so a match is one rule that can be cited.
CREATE TABLE sales.policy_passages (
  org_id          text         NOT NULL CHECK (org_id <> ''),
  document_id     text         NOT NULL,
  line            integer      NOT NULL CHECK (line > 0), -- where the rule is in the document
  content         text         NOT NULL CHECK (btrim(content) <> ''),
  embedding       vector(1024) NOT NULL,
  -- Numbers from two models can't be compared, so each row says which made it.
  embedding_model text         NOT NULL CHECK (embedding_model <> ''),
  PRIMARY KEY (org_id, document_id, line),
  -- With the company in it, a passage can't belong to another company's document.
  FOREIGN KEY (org_id, document_id) REFERENCES sales.policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- The same lines every business table needs (see 0008).
DO $$
DECLARE
  business_table regclass;
BEGIN
  FOREACH business_table IN ARRAY ARRAY['sales.policy_documents', 'sales.policy_passages']::regclass[]
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY one_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      business_table);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC, CURRENT_USER, stockroom_connector', business_table);
  END LOOP;
END
$$;

-- Replacing a document updates its row, deletes its old passages and adds the
-- new ones. So no DELETE on documents, and no UPDATE on passages: a passage's
-- text can never change while its embedding stays the old one.
GRANT SELECT, INSERT, UPDATE ON sales.policy_documents TO stockroom_connector;
GRANT SELECT, INSERT, DELETE ON sales.policy_passages TO stockroom_connector;

-- Products are found by what they are for, not only by name. All three are NULL
-- until somebody writes a description and `npm run embed` has read it.
ALTER TABLE sales.products
  ADD COLUMN description           text CHECK (btrim(description) <> ''),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_model     text CHECK (description_model <> ''),
  -- An embedding always comes with its text and its model.
  ADD CONSTRAINT products_description_embedded CHECK (
    (description_embedding IS NULL) = (description_model IS NULL)
    AND (description_embedding IS NULL OR description IS NOT NULL)
  );

-- One sentence per sample product, for the demo company. Row-level security is
-- forced on this table, so an owner without BYPASSRLS must say which company.
SELECT set_config('app.tenant_id', 'org_demo_stockroom', true);

-- Three carry a made-up product code, to compare search by words with search by meaning.
UPDATE sales.products p
SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg',        'Long-grain white rice in a 5 kg bag, for cooking biryani, pulao and everyday family meals.'),
  ('Cooking Oil 3L',          'Refined vegetable oil in a 3 litre bottle, for frying and everyday cooking.'),
  ('Black Tea 900g',          'Loose black tea leaves in a 900 g pack, for making strong hot tea with milk.'),
  ('Mineral Water 24-pack',   'Case of 24 small bottles of still drinking water, for shops, offices and events, code MWT-2400.'),
  ('Laundry Detergent 2kg',   'Washing powder in a 2 kg bag that removes stains from clothes, by hand or in a machine, code LDT-2050.'),
  ('Dishwashing Liquid 1L',   'Liquid soap in a 1 litre bottle that cuts grease on plates, pots and pans.'),
  ('Toilet Paper 12-roll',    'Pack of 12 soft tissue rolls for bathrooms at home or at work.'),
  ('Sugar 5kg',               'Fine white sugar in a 5 kg bag, for sweetening drinks, baking and desserts.'),
  ('Instant Noodles 30-pack', 'Box of 30 packets of quick noodles that are ready in three minutes, for a fast snack.'),
  ('Hand Soap 6-pack',        'Six bars of mild soap for washing hands and body.'),
  ('Toothpaste 3-pack',       'Three tubes of mint fluoride toothpaste for cleaning teeth and fresh breath.'),
  ('Thermal Label Printer',   'Desktop printer that prints shipping labels, barcodes and price stickers without ink, code TLP-4471.')
) AS d (name, description)
WHERE p.org_id = 'org_demo_stockroom' AND p.name = d.name;
