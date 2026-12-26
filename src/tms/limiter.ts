import { and, asc, eq, gt, sql } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { tenants, tmsRequestLog } from "@/db/schema";
import { TmsRateLimitError } from "./schemas";

export const TENANT_RPM_CAP = 28;
export const SYNC_RPM_CAP = 12;
const WINDOW_MS = 60_000;

export type TmsCallKind = "read" | "write" | "sync";

export type AcquireResult =
  | { allowed: true; logId: number }
  | { allowed: false; waitMs: number; reason: "blocked_until" | "tenant_cap" | "sync_cap" };

export async function tryAcquireRateLimitSlot(
  db: DbClient,
  tenantId: string,
  kind: TmsCallKind,
  now: Date = new Date(),
): Promise<AcquireResult> {
  const nowMs = now.getTime();
  const windowStart = new Date(nowMs - WINDOW_MS);

  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${tenantId})::bigint)`);

    const [tenantRow] = await tx
      .select({ blockedUntil: tenants.blockedUntil })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);

    if (tenantRow?.blockedUntil && tenantRow.blockedUntil.getTime() > nowMs) {
      return {
        allowed: false,
        waitMs: Math.max(50, tenantRow.blockedUntil.getTime() - nowMs),
        reason: "blocked_until" as const,
      };
    }

    const recent = await tx
      .select({
        kind: tmsRequestLog.kind,
        at: tmsRequestLog.at,
      })
      .from(tmsRequestLog)
      .where(and(eq(tmsRequestLog.tenantId, tenantId), gt(tmsRequestLog.at, windowStart)))
      .orderBy(asc(tmsRequestLog.at));

    if (recent.length >= TENANT_RPM_CAP) {
      const oldestAt = recent[0]?.at?.getTime() ?? nowMs;
      return {
        allowed: false,
        waitMs: Math.max(100, oldestAt + WINDOW_MS - nowMs + 50),
        reason: "tenant_cap" as const,
      };
    }

    if (kind === "sync") {
      const syncRows = recent.filter((r) => r.kind === "sync");
      if (syncRows.length >= SYNC_RPM_CAP) {
        const oldestSyncAt = syncRows[0]?.at?.getTime() ?? nowMs;
        return {
          allowed: false,
          waitMs: Math.max(100, oldestSyncAt + WINDOW_MS - nowMs + 50),
          reason: "sync_cap" as const,
        };
      }
    }

    const [inserted] = await tx
      .insert(tmsRequestLog)
      .values({
        tenantId,
        kind,
        status: null,
        ms: null,
        at: now,
      })
      .returning({ id: tmsRequestLog.id });

    return { allowed: true, logId: inserted!.id };
  });
}

export async function recordTmsRequestResult(
  db: DbClient,
  logId: number,
  status: number,
  ms: number,
): Promise<void> {
  await db
    .update(tmsRequestLog)
    .set({ status, ms })
    .where(eq(tmsRequestLog.id, logId));
}

export async function markTenantBlockedUntil(
  db: DbClient,
  tenantId: string,
  retryAfterSec: number,
  now: Date = new Date(),
): Promise<Date> {
  const blockedUntil = new Date(now.getTime() + Math.max(1, retryAfterSec) * 1000);
  await db
    .update(tenants)
    .set({
      blockedUntil: sql`GREATEST(coalesce(${tenants.blockedUntil}, to_timestamp(0)), ${blockedUntil.toISOString()}::timestamptz)`,
    })
    .where(eq(tenants.id, tenantId));
  return blockedUntil;
}

export interface AcquireSlotOptions {
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  maxWaitMs?: number;
}

export async function acquireRateLimitSlot(
  db: DbClient,
  tenantId: string,
  kind: TmsCallKind,
  opts: AcquireSlotOptions = {},
): Promise<number> {
  const now = opts.now ?? (() => new Date());
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const maxWaitMs = opts.maxWaitMs ?? 30_000;
  let totalWaited = 0;

  while (true) {
    const res = await tryAcquireRateLimitSlot(db, tenantId, kind, now());
    if (res.allowed) {
      return res.logId;
    }
    if (totalWaited + res.waitMs > maxWaitMs) {
      throw new TmsRateLimitError(Math.ceil(res.waitMs / 1000), `Rate limit wait exceeded (${res.reason})`);
    }
    await sleep(res.waitMs);
    totalWaited += res.waitMs;
  }
}
