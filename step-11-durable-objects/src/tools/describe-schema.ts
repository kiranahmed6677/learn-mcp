import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../db/client";
import { requireTenant } from "../tenant/context";
import { databaseError } from "./errors";

// The tables this tool may describe, with what each one is for. The structure
// is read live from Postgres's catalog; this list only decides which tables
// are shown, so a new table appears here once someone adds it on purpose.
const TABLES = {
  normalized: {
    "sales.customers": "One row per customer: name, email and current city.",
    "sales.categories": "One row per product category.",
    "sales.products": "One row per product, with its category, today's catalog price (list_price) and a description used to find it by meaning.",
    "sales.orders": "One row per order: who ordered and when.",
    "sales.order_items":
      "One row per order line: which product, how many, and unit_price, the price actually paid (a copy on purpose, so past sales keep their price when the catalog changes).",
  },
  flat: {
    "staging.flat_sales":
      "The original spreadsheet: one row per order line, repeating the customer and product details on every row, with a few cells holding several products.",
    "staging.order_lines_1nf": "First normal form: the spreadsheet with one value per cell.",
    "staging.orders_2nf": "Second normal form: one row per order with its date and customer.",
    "staging.order_lines_2nf": "Second normal form: the order lines without the order's own facts.",
  },
} as const;

type TableName = keyof (typeof TABLES)["normalized"] | keyof (typeof TABLES)["flat"];

const inputSchema = z.strictObject({
  design: z
    .enum(["normalized", "flat", "all"])
    .default("normalized")
    .describe(
      "normalized: the sales tables the business questions use (default). flat: the original spreadsheet and the 1NF and 2NF steps towards the normalized design. all: both.",
    ),
});

const columnSchema = z.object({ name: z.string(), type: z.string(), nullable: z.boolean() });
const tableSchema = z.object({
  table: z.string().describe("schema.table"),
  purpose: z.string(),
  rowsForYourCompany: z.number().int(),
  columns: z.array(columnSchema),
  primaryKey: z.array(z.string()),
  uniqueKeys: z.array(z.array(z.string())),
  foreignKeys: z.array(z.object({ columns: z.array(z.string()), references: z.string(), referencedColumns: z.array(z.string()) })),
});
const outputSchema = z.object({ tables: z.array(tableSchema) });

// Postgres's own catalog: keys and the columns they cover, in key order.
const KEYS_SQL = `
  SELECT ns.nspname || '.' || rel.relname AS "table", con.contype AS kind,
         array(SELECT a.attname FROM unnest(con.conkey) WITH ORDINALITY k(n, i)
               JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n ORDER BY k.i)::text[] AS columns,
         fns.nspname || '.' || frel.relname AS references,
         array(SELECT a.attname FROM unnest(con.confkey) WITH ORDINALITY k(n, i)
               JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.n ORDER BY k.i)::text[] AS ref_columns
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  JOIN pg_namespace ns ON ns.oid = rel.relnamespace
  LEFT JOIN pg_class frel ON frel.oid = con.confrelid
  LEFT JOIN pg_namespace fns ON fns.oid = frel.relnamespace
  WHERE ns.nspname || '.' || rel.relname = ANY($1) AND con.contype IN ('p', 'u', 'f')
  ORDER BY 1, con.conname`;

const COLUMNS_SQL = `
  SELECT table_schema || '.' || table_name AS "table", column_name AS name,
         -- An added type, such as pgvector's vector, has its name in udt_name.
         CASE data_type WHEN 'USER-DEFINED' THEN udt_name ELSE data_type END AS type, is_nullable = 'YES' AS nullable
  FROM information_schema.columns
  WHERE table_schema || '.' || table_name = ANY($1)
  ORDER BY 1, ordinal_position`;

/** Counts the company's rows in each table. Table names come from TABLES, never from input. */
function countSql(tables: TableName[]): string {
  return tables.map((t) => `SELECT '${t}' AS "table", count(*)::int AS n FROM ${t} WHERE org_id = $1`).join(" UNION ALL ");
}

export function registerDescribeSchema(server: McpServer): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe how the company's sales data is organized: each table's purpose, columns and types, primary keys, unique keys and foreign keys, and how many rows the user's company has in it. Use this when the user asks what data exists, how the database is designed or normalized, or how tables relate, or before explaining an answer from answer_business_question. Choose design 'flat' to show the original spreadsheet and the 1NF and 2NF steps.",
      inputSchema,
      outputSchema,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ design }, ctx) => {
      const purposes: Record<string, string> =
        design === "all" ? { ...TABLES.normalized, ...TABLES.flat } : { ...TABLES[design] };
      const names = Object.keys(purposes) as TableName[];

      let columns, keys, counts;
      try {
        ({ columns, keys, counts } = await forTenant(ctx, async (c, orgId) => ({
          columns: (await c.query<{ table: string; name: string; type: string; nullable: boolean }>(COLUMNS_SQL, [names])).rows,
          keys: (
            await c.query<{ table: string; kind: "p" | "u" | "f"; columns: string[]; references: string | null; ref_columns: string[] }>(
              KEYS_SQL,
              [names],
            )
          ).rows,
          counts: (await c.query<{ table: string; n: number }>(countSql(names), [orgId])).rows,
        })));
      } catch (error) {
        return databaseError(requireTenant(ctx), "describe_schema", error, "Try again in a moment.");
      }

      const tables = names.map((table) => ({
        table,
        purpose: purposes[table]!,
        rowsForYourCompany: counts.find((r) => r.table === table)?.n ?? 0,
        columns: columns.filter((col) => col.table === table).map(({ name, type, nullable }) => ({ name, type, nullable })),
        primaryKey: keys.find((k) => k.table === table && k.kind === "p")?.columns ?? [],
        uniqueKeys: keys.filter((k) => k.table === table && k.kind === "u").map((k) => k.columns),
        foreignKeys: keys
          .filter((k) => k.table === table && k.kind === "f")
          .map((k) => ({ columns: k.columns, references: k.references ?? "", referencedColumns: k.ref_columns })),
      }));

      const text = tables
        .map((t) => {
          const fks = t.foreignKeys.map((f) => `(${f.columns.join(", ")}) → ${f.references}`).join("; ");
          return [
            `${t.table}: ${t.purpose} Your company has ${t.rowsForYourCompany} row(s).`,
            `  columns: ${t.columns.map((col) => `${col.name} ${col.type}${col.nullable ? "" : " not null"}`).join(", ")}`,
            `  primary key: (${t.primaryKey.join(", ")})`,
            ...(t.uniqueKeys.length ? [`  unique: ${t.uniqueKeys.map((u) => `(${u.join(", ")})`).join(", ")}`] : []),
            ...(fks ? [`  foreign keys: ${fks}`] : []),
          ].join("\n");
        })
        .join("\n\n");
      return { content: [{ type: "text", text }], structuredContent: { tables } };
    },
  );
}
