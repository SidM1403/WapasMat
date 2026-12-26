import * as dotenv from "dotenv";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { log } from "@/server/log";

dotenv.config({ path: ".env.local" });
dotenv.config();

async function runMigrateWithUrl(url: string, prepare: boolean): Promise<void> {
  const client = postgres(url, { prepare, max: 1, connect_timeout: 8 });
  try {
    const db = drizzle(client);
    await migrate(db, { migrationsFolder: "./drizzle" });
  } finally {
    await client.end({ timeout: 2 }).catch(() => undefined);
  }
}

async function main(): Promise<void> {
  const directUrl = process.env.DIRECT_URL;
  const poolerUrl = process.env.DATABASE_URL;

  if (directUrl) {
    try {
      await runMigrateWithUrl(directUrl, true);
      log.info("db_migrate_completed", { source: "direct", ok: true });
      return;
    } catch (err) {
      log.warn("db_migrate_direct_fallback", {
        source: "direct",
        ok: false,
        errorCode: err instanceof Error ? err.name : "DIRECT_ERR",
      });
    }
  }

  if (!poolerUrl) {
    throw new Error("DATABASE_URL is required for migrations");
  }

  await runMigrateWithUrl(poolerUrl, false);
  log.info("db_migrate_completed", { source: "pooler", ok: true });
}

main().catch((err) => {
  log.error("db_migrate_failed", {
    ok: false,
    errorCode: err instanceof Error ? err.name : "MIGRATE_ERR",
  });
  process.exitCode = 1;
});
