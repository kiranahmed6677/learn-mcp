-- A dedicated database belongs to one company: two rows can't name the same
-- binding. Shared companies have no binding, and SQLite allows many NULLs here.
CREATE UNIQUE INDEX "tenants_binding_uidx" ON "tenants" ("binding");
