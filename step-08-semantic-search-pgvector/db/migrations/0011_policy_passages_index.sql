-- 0011: a vector index (HNSW) on the policy passages.
--
-- Without it, a search compares the question with every passage of the company.
-- That is exact, and fast for hundreds of passages. HNSW links passages that are
-- close to each other and walks along the links, so it reads only a few of them.
-- It is much faster for a company with thousands, but it can miss a near one.
-- Postgres chooses for each search, and keeps using the primary key for small
-- companies.
--
-- One index holds every company of the database, and Postgres drops the other
-- companies' rows after the index has found them. Without a safeguard, a small
-- company could then get too few results, or none. forTenant (src/db/client.ts)
-- therefore sets hnsw.iterative_scan: keep looking until there are enough.
--
-- vector_cosine_ops matches the <=> in the query. Another operator wouldn't use
-- this index. Products get none: a catalog is small, and find_products sorts by
-- code match first, which a vector index can't do.

CREATE INDEX policy_passages_embedding ON sales.policy_passages USING hnsw (embedding vector_cosine_ops);
