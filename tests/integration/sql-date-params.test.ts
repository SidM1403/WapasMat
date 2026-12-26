import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DbClient } from "@/db/client";
import * as schema from "@/db/schema";
import { sendOutbound } from "@/server/outbound";
import { markTenantBlockedUntil } from "@/tms/limiter";

describe("SQL parameter serialization regression (no raw Date objects)", () => {
  let pg: PGlite;
  let db: DbClient;
  let capturedQueries: Array<{ sql: string; params: unknown[] }>;

  beforeEach(async () => {
    pg = new PGlite();
    capturedQueries = [];

    const migDb = drizzle(pg, { schema });
    await migrate(migDb, { migrationsFolder: "./drizzle" });

    // Wrap pg.query and pg.transaction(tx.query) after migrations so every runtime query param is inspected.
    type QueryFn = (queryText: string, params?: unknown[], ...rest: unknown[]) => Promise<unknown>;
    const wrapQueryOwner = (owner: { query: QueryFn }) => {
      const originalQuery = owner.query.bind(owner);
      owner.query = (queryText, params, ...rest) => {
        if (Array.isArray(params)) {
          capturedQueries.push({ sql: queryText, params: [...params] });
        }
        return originalQuery(queryText, params, ...rest);
      };
    };

    wrapQueryOwner(pg as unknown as { query: QueryFn });
    const originalTransaction = pg.transaction.bind(pg);
    (
      pg as unknown as {
        transaction: <T>(cb: (tx: unknown) => Promise<T>) => Promise<T>;
      }
    ).transaction = (cb) =>
      originalTransaction(async (tx) => {
        wrapQueryOwner(tx as unknown as { query: QueryFn });
        return cb(tx);
      });

    db = drizzle(pg, { schema }) as unknown as DbClient;
  });

  afterEach(async () => {
    await pg.close();
  });

  it("never passes raw Date instances in sendOutbound or markTenantBlockedUntil query params", async () => {
    const [tenant] = await db
      .insert(schema.tenants)
      .values({ name: "date-check", apiKeyHash: "hash-date", apiKeyEnc: "enc-date" })
      .returning();
    const [shipment] = await db
      .insert(schema.shipments)
      .values({ tenantId: tenant!.id, awb: "DLV_DATE_1", brand: "Wakefit" })
      .returning();
    const [ndr] = await db
      .insert(schema.ndrEvents)
      .values({
        tenantId: tenant!.id,
        shipmentId: shipment!.id,
        ndrId: "NDR_DATE_1",
        reasonCode: "CUSTOMER_NOT_REACHABLE",
      })
      .returning();
    const [conv] = await db
      .insert(schema.conversations)
      .values({
        tenantId: tenant!.id,
        shipmentId: shipment!.id,
        ndrEventId: ndr!.id,
        channel: "eval",
        state: "AWAITING_REPLY",
      })
      .returning();

    capturedQueries = [];

    const t1 = new Date("2026-12-26T14:00:00.000Z");
    const t2 = new Date("2026-12-26T14:05:00.000Z");

    await sendOutbound(db, {
      tenantId: tenant!.id,
      conversationId: conv!.id,
      phoneHash: null,
      sender: "bot",
      body: "First message",
      templateKey: "opener.not_reachable",
      now: t1,
    });

    await sendOutbound(db, {
      tenantId: tenant!.id,
      conversationId: conv!.id,
      phoneHash: null,
      sender: "bot",
      body: "Second message",
      templateKey: "ask.date",
      now: t2,
    });

    const blocked1 = await markTenantBlockedUntil(db, tenant!.id, 10, t1);
    const blocked2 = await markTenantBlockedUntil(db, tenant!.id, 2, t1);
    expect(blocked1.getTime()).toBeGreaterThan(blocked2.getTime());

    expect(
      capturedQueries.some(
        (q) =>
          q.sql.toLowerCase().includes('"conversations"') &&
          q.sql.toLowerCase().includes("coalesce"),
      ),
    ).toBe(true);
    expect(
      capturedQueries.some(
        (q) =>
          q.sql.toLowerCase().includes('"tenants"') &&
          q.sql.toLowerCase().includes("greatest"),
      ),
    ).toBe(true);
    for (const q of capturedQueries) {
      for (const param of q.params) {
        expect(param instanceof Date, `Raw Date found in params for SQL: ${q.sql}`).toBe(false);
      }
    }

    const [updatedConv] = await db
      .select({ firstOutboundAt: schema.conversations.firstOutboundAt })
      .from(schema.conversations)
      .where(eq(schema.conversations.id, conv!.id));
    expect(updatedConv?.firstOutboundAt?.toISOString()).toBe(t1.toISOString());

    const [updatedTenant] = await db
      .select({ blockedUntil: schema.tenants.blockedUntil })
      .from(schema.tenants)
      .where(eq(schema.tenants.id, tenant!.id));
    expect(updatedTenant?.blockedUntil?.toISOString()).toBe(blocked1.toISOString());
  });
});
