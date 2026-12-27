import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { getEnv } from "@/server/env";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;
export type DbClient = PgDatabase<PgQueryResultHKT, typeof schema>;

let pgClient: Sql | null = null;
let dbInstance: Database | null = null;

/**
 * Returns the memoized Drizzle DB client configured for Supabase Supavisor transaction pooler
 * (prepare: false per Section 12).
 */
export function getDb(): Database {
  if (!dbInstance) {
    const env = getEnv();
    pgClient = postgres(env.DATABASE_URL, {
      prepare: false,
      max: 5,
    });
    dbInstance = drizzle(pgClient, { schema });
  }
  return dbInstance;
}

export function getPgClient(): Sql | null {
  return pgClient;
}

export async function checkDbHealth(): Promise<boolean> {
  const db = getDb();
  await db.execute(sql`select 1`);
  return true;
}

export async function closeDb(): Promise<void> {
  if (pgClient) {
    await pgClient.end();
    pgClient = null;
    dbInstance = null;
  }
}
