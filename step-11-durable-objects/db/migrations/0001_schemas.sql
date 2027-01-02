-- 0001: the two schemas (named groups of tables) the business data lives in.
--   staging: the flat sales spreadsheet as it arrives, kept to compare designs.
--   sales:   the normalized (3NF) tables the tools read.
-- The tables themselves come in the next migrations.
CREATE SCHEMA IF NOT EXISTS staging;
CREATE SCHEMA IF NOT EXISTS sales;
