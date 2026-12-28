// Applies the same numbered migrations to every tenant database, so the shared
// and the dedicated ones never drift apart.
//
//   npm run db:migrate:all -- dev     your local branches
//   npm run db:migrate:all -- live    the databases behind the deployed server
//
// One database at a time. If one fails, it stops there. Running it again is
// safe: a database that is up to date is left alone.

import { describeTarget, migrate } from "./migrate.ts";
import { readTenantUrls } from "./tenant-databases.ts";

export async function migrateAll(
  databases: { binding: string; url: string }[],
  dir?: string,
  log: (line: string) => void = console.log,
): Promise<void> {
  const done: string[] = [];
  for (const { binding, url } of databases) {
    log(`${binding}: migrating ${describeTarget(url)}`);
    try {
      await migrate(url, dir, log);
    } catch (error) {
      const waiting = databases.slice(done.length + 1).map((d) => d.binding);
      throw new Error(
        `${binding} failed: ${(error as Error).message}\n` +
          `Up to date: ${done.join(", ") || "none"}. Not tried: ${waiting.join(", ") || "none"}. Fix the problem, then run this again.`,
      );
    }
    done.push(binding);
  }
  log(`all ${done.length} tenant databases are up to date`);
}

if (import.meta.main) {
  const stage = process.argv[2];
  if (stage !== "dev" && stage !== "live") {
    console.error("Usage: npm run db:migrate:all -- dev   (or live)");
    process.exit(1);
  }
  try {
    await migrateAll(readTenantUrls(stage, "DATABASE_URL"));
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
