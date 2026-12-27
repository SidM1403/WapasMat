import { randomBytes } from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { ndrEvents, syncState, tenants } from "@/db/schema";
import { decryptSecret, encryptSecret, sha256Hex } from "@/server/crypto";
import { getEnv } from "@/server/env";
import { extractSafeErrorFields, log } from "@/server/log";
import {
  getCryptoAndTiming,
  startConversationForNdr,
  upsertNdrAndShipment,
} from "@/server/orchestrator";
import {
  TmsAuthError,
  type TmsClient,
  TmsRateLimitError,
  type TmsShipment,
} from "./schemas";

const DEFAULT_MAX_SYNC_PAGES = 5;
const DEFAULT_MAX_OUTREACH_PER_CYCLE = 25;

export type TenantRow = typeof tenants.$inferSelect;
export type SyncStateRow = typeof syncState.$inferSelect;

export interface SyncDeps {
  db: DbClient;
  tms: TmsClient;
  now?: () => Date;
  appEncKey?: string;
  hashPepper?: string;
  tmsApiKey?: string;
  reminderDelayMinutes?: number;
  escalateAfterMinutes?: number;
}

export async function getPrimaryTenant(db: DbClient): Promise<TenantRow | null> {
  const [primary] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.isPrimary, true))
    .limit(1);
  return primary ?? null;
}

/**
 * Ensures the primary tenant row (from TMS_API_KEY) and its sync_state row exist.
 * Returns null if TMS_API_KEY is not configured.
 */
export async function ensurePrimaryTenant(
  db: DbClient,
  options: { tmsApiKey?: string; appEncKey?: string; now?: () => Date } = {},
): Promise<TenantRow | null> {
  const now = options.now ?? (() => new Date());
  const existing = await getPrimaryTenant(db);
  let tmsApiKey = (options.tmsApiKey ?? "").trim();
  if (!tmsApiKey) {
    try {
      tmsApiKey = getEnv().TMS_API_KEY.trim();
    } catch {
      tmsApiKey = (process.env.TMS_API_KEY ?? "").trim();
    }
  }

  if (existing) {
    if (!existing.webhookSecret) {
      const secret = randomBytes(24).toString("hex");
      const [updated] = await db
        .update(tenants)
        .set({ webhookSecret: secret })
        .where(eq(tenants.id, existing.id))
        .returning();
      await db
        .insert(syncState)
        .values({ tenantId: existing.id, nextPage: 1, running: false })
        .onConflictDoNothing({ target: syncState.tenantId });
      return updated ?? existing;
    }
    await db
      .insert(syncState)
      .values({ tenantId: existing.id, nextPage: 1, running: false })
      .onConflictDoNothing({ target: syncState.tenantId });
    return existing;
  }

  if (!tmsApiKey) {
    return null;
  }

  const cryptoCfg = getCryptoAndTiming({ db, appEncKey: options.appEncKey } as never);
  const apiKeyHash = sha256Hex(tmsApiKey);
  const webhookSecret = randomBytes(24).toString("hex");

  const [byHash] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.apiKeyHash, apiKeyHash))
    .limit(1);

  let tenant: TenantRow | undefined;
  if (byHash) {
    await db.update(tenants).set({ isPrimary: false }).where(ne(tenants.id, byHash.id));
    const [updated] = await db
      .update(tenants)
      .set({
        isPrimary: true,
        webhookSecret: byHash.webhookSecret ?? webhookSecret,
      })
      .where(eq(tenants.id, byHash.id))
      .returning();
    tenant = updated ?? byHash;
  } else {
    const apiKeyEnc = encryptSecret(tmsApiKey, cryptoCfg.appEncKey);
    const [created] = await db
      .insert(tenants)
      .values({
        name: "primary",
        apiKeyHash,
        apiKeyEnc,
        isPrimary: true,
        webhookSecret,
        createdAt: now(),
      })
      .onConflictDoNothing({ target: tenants.apiKeyHash })
      .returning();
    tenant = created;
  }

  if (!tenant) {
    tenant = await getPrimaryTenant(db) ?? undefined;
  }
  if (!tenant) return null;

  await db
    .insert(syncState)
    .values({ tenantId: tenant.id, nextPage: 1, running: false })
    .onConflictDoNothing({ target: syncState.tenantId });

  return tenant;
}

export async function getPrimarySyncStatus(
  db: DbClient,
): Promise<{
  nextPage: number;
  running: boolean;
  lastCompletedAt: string | null;
  lastError: string | null;
}> {
  const tenant = await getPrimaryTenant(db);
  if (!tenant) {
    return { nextPage: 1, running: false, lastCompletedAt: null, lastError: null };
  }
  const [state] = await db
    .select()
    .from(syncState)
    .where(eq(syncState.tenantId, tenant.id))
    .limit(1);
  if (!state) {
    return { nextPage: 1, running: false, lastCompletedAt: null, lastError: null };
  }
  return {
    nextPage: state.nextPage ?? 1,
    running: Boolean(state.running),
    lastCompletedAt: state.lastCompletedAt ? state.lastCompletedAt.toISOString() : null,
    lastError: state.lastError ?? null,
  };
}

/**
 * Runs a bounded number of paginated GET /v1/ndr?status=open pages, saving the cursor
 * after every page. Initial backfill (lastCompletedAt === null) never starts conversations;
 * newly arrived NDRs on subsequent sync cycles start outreach automatically.
 */
export async function syncNdrPages(
  deps: SyncDeps,
  tenant: TenantRow,
  options: {
    maxPages?: number;
    deadlineMs?: number;
    maxOutreach?: number;
    forceStartFromPage1?: boolean;
  } = {},
): Promise<{
  pagesProcessed: number;
  upserted: number;
  outreachStarted: number;
  completedCycle: boolean;
  lastError: string | null;
}> {
  const now = deps.now ?? (() => new Date());
  const { appEncKey, hashPepper } = getCryptoAndTiming({
    db: deps.db,
    appEncKey: deps.appEncKey,
    hashPepper: deps.hashPepper,
    reminderDelayMinutes: deps.reminderDelayMinutes,
    escalateAfterMinutes: deps.escalateAfterMinutes,
  } as never);

  const apiKey = decryptSecret(tenant.apiKeyEnc, appEncKey);
  const maxPages = options.maxPages ?? DEFAULT_MAX_SYNC_PAGES;
  const maxOutreach = options.maxOutreach ?? DEFAULT_MAX_OUTREACH_PER_CYCLE;
  const deadlineMs = options.deadlineMs ?? now().getTime() + 45_000;

  await deps.db
    .insert(syncState)
    .values({ tenantId: tenant.id, nextPage: 1, running: false })
    .onConflictDoNothing({ target: syncState.tenantId });

  const [initialSyncRow] = await deps.db
    .select()
    .from(syncState)
    .where(eq(syncState.tenantId, tenant.id))
    .limit(1);

  const isBackfillCycle = initialSyncRow?.lastCompletedAt === null;
  let currentPage = options.forceStartFromPage1 ? 1 : Math.max(1, initialSyncRow?.nextPage ?? 1);

  await deps.db
    .update(syncState)
    .set({ running: true, nextPage: currentPage, lastError: null })
    .where(eq(syncState.tenantId, tenant.id));

  let pagesProcessed = 0;
  let upserted = 0;
  let outreachStarted = 0;
  let completedCycle = false;
  let lastError: string | null = null;

  try {
    for (let i = 0; i < maxPages; i++) {
      if (now().getTime() >= deadlineMs) {
        break;
      }

      const { data } = await deps.tms.listNdrs(
        { tenantId: tenant.id, apiKey, kind: "sync" },
        { status: "open", page: currentPage, perPage: 50 },
      );

      pagesProcessed += 1;
      const pageNow = now();

      for (const ndrItem of data.data) {
        const res = await upsertNdrAndShipment(deps.db, {
          tenantId: tenant.id,
          ndrItem,
          appEncKey,
          hashPepper,
          now: pageNow,
          source: "poll",
        });
        upserted += 1;

        const isOpen = (ndrItem.status ?? "open") === "open";
        const isPostTenantArrival =
          !tenant.createdAt ||
          (res.ndrEvent.attemptedAt !== null &&
            res.ndrEvent.attemptedAt.getTime() >= tenant.createdAt.getTime());
        if (
          tenant.isPrimary &&
          !isBackfillCycle &&
          res.ndrInserted &&
          isOpen &&
          isPostTenantArrival &&
          outreachStarted < maxOutreach
        ) {
          const started = await startConversationForNdr(
            {
              db: deps.db,
              appEncKey,
              hashPepper,
              reminderDelayMinutes: deps.reminderDelayMinutes,
              escalateAfterMinutes: deps.escalateAfterMinutes,
            },
            {
              tenantId: tenant.id,
              shipment: res.shipment,
              ndrEvent: res.ndrEvent,
              channel: "web",
              actor: "sync",
              reuseActiveOnly: false,
              now: pageNow,
            },
          );
          if (started.created && !started.optedOut) {
            outreachStarted += 1;
          }
        }
      }

      if (data.next_page === null || data.next_page === undefined) {
        completedCycle = true;
        currentPage = 1;
        await deps.db
          .update(syncState)
          .set({
            nextPage: 1,
            lastCompletedAt: pageNow,
            lastError: null,
          })
          .where(eq(syncState.tenantId, tenant.id));
        break;
      }

      currentPage = data.next_page;
      await deps.db
        .update(syncState)
        .set({
          nextPage: currentPage,
          lastError: null,
        })
        .where(eq(syncState.tenantId, tenant.id));
    }
  } catch (err) {
    const safe = extractSafeErrorFields(err);
    lastError =
      err instanceof TmsAuthError
        ? "TMS_AUTH_FAILED"
        : err instanceof TmsRateLimitError
          ? "TMS_RATE_LIMITED"
          : String(safe.errorCode ?? "SYNC_FAILED");
    await deps.db
      .update(syncState)
      .set({ lastError })
      .where(eq(syncState.tenantId, tenant.id));
    log.warn("sync_page_failed", {
      tenantId: tenant.id,
      page: currentPage,
      ok: false,
      ...safe,
    });
  } finally {
    await deps.db
      .update(syncState)
      .set({ running: false })
      .where(eq(syncState.tenantId, tenant.id));
  }

  log.info("sync_pages_finished", {
    tenantId: tenant.id,
    page: currentPage,
    count: pagesProcessed,
    ok: lastError === null,
  });

  return { pagesProcessed, upserted, outreachStarted, completedCycle, lastError };
}

export function extractAwbHint(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.awb,
    (obj.data as Record<string, unknown> | undefined)?.awb,
    (obj.shipment as Record<string, unknown> | undefined)?.awb,
    (obj.ndr as Record<string, unknown> | undefined)?.awb,
    (obj.event as Record<string, unknown> | undefined)?.awb,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length > 0 && c.trim().length <= 64) {
      return c.trim();
    }
  }
  return null;
}

/**
 * Handles an incoming TMS webhook hint cleanly: validates secret, treats payload strictly as
 * an AWB hint, re-fetches authoritative NDR + shipment state from TMS, upserts, and starts
 * outreach only for open non-opted-out NDRs without an existing conversation.
 */
export async function handleTmsWebhook(
  deps: SyncDeps,
  input: { secret: string; payload: unknown },
): Promise<{
  found: boolean;
  awb: string | null;
  outreachStarted: boolean;
}> {
  const [tenant] = await deps.db
    .select()
    .from(tenants)
    .where(eq(tenants.webhookSecret, input.secret))
    .limit(1);

  if (!tenant) {
    return { found: false, awb: null, outreachStarted: false };
  }

  const now = deps.now ?? (() => new Date());
  const currentNow = now();
  const awb = extractAwbHint(input.payload);

  if (!awb) {
    await syncNdrPages(deps, tenant, { maxPages: 1 });
    return { found: true, awb: null, outreachStarted: false };
  }

  const { appEncKey, hashPepper } = getCryptoAndTiming({
    db: deps.db,
    appEncKey: deps.appEncKey,
    hashPepper: deps.hashPepper,
    reminderDelayMinutes: deps.reminderDelayMinutes,
    escalateAfterMinutes: deps.escalateAfterMinutes,
  } as never);
  const apiKey = decryptSecret(tenant.apiKeyEnc, appEncKey);
  const tmsCtx = { tenantId: tenant.id, apiKey, kind: "read" as const };

  const ndrRes = await deps.tms.listNdrs(tmsCtx, { awb });
  const ndrItem = ndrRes.data.data[0];
  if (!ndrItem) {
    return { found: true, awb, outreachStarted: false };
  }

  let tmsShipment: TmsShipment | undefined;
  try {
    const shipRes = await deps.tms.getShipment(tmsCtx, awb);
    tmsShipment = shipRes.data;
  } catch {
    // Proceed with NDR payload if shipment GET fails transiently
  }

  const { shipment, ndrEvent } = await upsertNdrAndShipment(deps.db, {
    tenantId: tenant.id,
    ndrItem,
    tmsShipment,
    appEncKey,
    hashPepper,
    now: currentNow,
    source: "webhook",
  });

  // Check if NDR is open before starting outreach
  const [latestNdr] = await deps.db
    .select({ status: ndrEvents.status })
    .from(ndrEvents)
    .where(and(eq(ndrEvents.id, ndrEvent.id)))
    .limit(1);

  if ((latestNdr?.status ?? "open") !== "open") {
    return { found: true, awb, outreachStarted: false };
  }

  const started = await startConversationForNdr(
    {
      db: deps.db,
      appEncKey,
      hashPepper,
      reminderDelayMinutes: deps.reminderDelayMinutes,
      escalateAfterMinutes: deps.escalateAfterMinutes,
    },
    {
      tenantId: tenant.id,
      shipment,
      ndrEvent,
      tmsOptedOut: Boolean(tmsShipment?.opted_out),
      channel: "web",
      actor: "webhook",
      reuseActiveOnly: false,
      now: currentNow,
    },
  );

  log.info("webhook_processed", {
    tenantId: tenant.id,
    shipmentId: shipment.id,
    ndrEventId: ndrEvent.id,
    awb,
    ok: true,
  });

  return {
    found: true,
    awb,
    outreachStarted: started.created && !started.optedOut,
  };
}
