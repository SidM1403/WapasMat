import { and, eq, inArray, isNotNull, isNull, lte, lt, ne, or, sql } from "drizzle-orm";
import type { Sql } from "postgres";
import { getPgClient, type DbClient } from "@/db/client";
import {
  conversations,
  ndrEvents,
  optOuts,
  shipments,
  tenants,
  timelineEvents,
  tmsOperations,
} from "@/db/schema";
import { getReminderReply, renderVerifiedReply } from "@/engine/machine";
import { decryptSecret, effectivePhoneHashForShipment, isSharedPlaceholderPhone } from "@/server/crypto";
import { extractSafeErrorFields, log } from "@/server/log";
import { dbConvToEngineState, getCryptoAndTiming } from "@/server/orchestrator";
import { sendOutbound } from "@/server/outbound";
import { executeOperation, reconcileOperation } from "@/tms/executor";
import type { TmsClient, TmsOpType } from "@/tms/schemas";
import { ensurePrimaryTenant, syncNdrPages } from "@/tms/sync";

const TICK_ADVISORY_LOCK_KEY = 874201;
const DEFAULT_TICK_BUDGET_MS = 50_000;
const STALE_IN_FLIGHT_MS = 60_000;
const RECONCILE_ESCALATION_AGE_MS = 30 * 60_000;

export interface TickDeps {
  db: DbClient;
  tms: TmsClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  pgSql?: Sql | null;
  budgetMs?: number;
  maxSyncPages?: number;
  appEncKey?: string;
  hashPepper?: string;
  tmsApiKey?: string;
  reminderDelayMinutes?: number;
  escalateAfterMinutes?: number;
}

export interface TickResult {
  skipped?: boolean;
  reminders: number;
  escalations: number;
  reconciled: number;
  pages: number;
}

async function acquireTickAdvisoryLock(
  db: DbClient,
  pgSql: Sql | null,
): Promise<{ acquired: boolean; release: () => Promise<void> }> {
  if (pgSql) {
    const reserved = await pgSql.reserve();
    try {
      const rows = await reserved`SELECT pg_try_advisory_lock(${TICK_ADVISORY_LOCK_KEY}) AS acquired`;
      const acquired = Boolean(rows[0]?.acquired);
      if (!acquired) {
        reserved.release();
        return { acquired: false, release: async () => {} };
      }
      return {
        acquired: true,
        release: async () => {
          try {
            await reserved`SELECT pg_advisory_unlock(${TICK_ADVISORY_LOCK_KEY})`;
          } catch {
            // ignore unlock failure during shutdown
          } finally {
            reserved.release();
          }
        },
      };
    } catch (err) {
      reserved.release();
      throw err;
    }
  }

  const res = await db.execute(
    sql`SELECT pg_try_advisory_lock(${TICK_ADVISORY_LOCK_KEY}) AS acquired`,
  );
  const firstRow = (res as unknown as { rows?: Array<{ acquired?: unknown }> }).rows?.[0] ??
    (Array.isArray(res) ? (res[0] as { acquired?: unknown } | undefined) : undefined);
  const acquired = firstRow?.acquired === true;
  if (!acquired) {
    return { acquired: false, release: async () => {} };
  }
  return {
    acquired: true,
    release: async () => {
      try {
        await db.execute(sql`SELECT pg_advisory_unlock(${TICK_ADVISORY_LOCK_KEY})`);
      } catch {
        // ignore unlock failure
      }
    },
  };
}

/**
 * Executes one bounded background maintenance cycle (<=50 s budget):
 * 1. Sends up to 1 idempotent reminder per unanswered conversation.
 * 2. Escalates unanswered conversations past escalate_at.
 * 3. Reconciles pending opt-outs and unknown/stale in_flight TMS operations.
 * 4. Syncs a bounded number of NDR pages for the primary tenant.
 */
export async function runTick(deps: TickDeps): Promise<TickResult> {
  const now = deps.now ?? (() => new Date());
  const startedMs = now().getTime();
  const budgetMs = deps.budgetMs ?? DEFAULT_TICK_BUDGET_MS;
  const deadlineMs = startedMs + budgetMs;
  const pgSql = deps.pgSql !== undefined ? deps.pgSql : getPgClient();

  const lock = await acquireTickAdvisoryLock(deps.db, pgSql);
  if (!lock.acquired) {
    return { skipped: true, reminders: 0, escalations: 0, reconciled: 0, pages: 0 };
  }

  let reminders = 0;
  let escalations = 0;
  let reconciled = 0;
  let pages = 0;

  const { appEncKey, hashPepper, reminderDelayMinutes, escalateAfterMinutes } =
    getCryptoAndTiming(deps);

  try {
    // 1. Atomic single reminders (primary tenant web conversations only, WHERE reminder_sent_at IS NULL)
    const reminderNow = now();
    const reminderCandidates = await deps.db
      .select({ id: conversations.id })
      .from(conversations)
      .innerJoin(tenants, eq(conversations.tenantId, tenants.id))
      .where(
        and(
          eq(tenants.isPrimary, true),
          eq(conversations.channel, "web"),
          eq(conversations.state, "AWAITING_REPLY"),
          eq(conversations.mode, "ai"),
          isNull(conversations.reminderSentAt),
          isNull(conversations.lastInboundAt),
          lte(conversations.reminderDueAt, reminderNow),
        ),
      )
      .limit(25);

    for (const candidate of reminderCandidates) {
      if (now().getTime() >= deadlineMs - 10_000) break;

      const claimNow = now();
      const [claimed] = await deps.db
        .update(conversations)
        .set({
          reminderSentAt: claimNow,
          version: sql`${conversations.version} + 1`,
        })
        .where(
          and(
            eq(conversations.id, candidate.id),
            eq(conversations.state, "AWAITING_REPLY"),
            eq(conversations.mode, "ai"),
            isNull(conversations.reminderSentAt),
            isNull(conversations.lastInboundAt),
          ),
        )
        .returning();

      if (!claimed) continue;

      const [shipment] = await deps.db
        .select({ phoneHash: shipments.phoneHash, phoneEnc: shipments.phoneEnc })
        .from(shipments)
        .where(eq(shipments.id, claimed.shipmentId))
        .limit(1);

      const rem = getReminderReply(dbConvToEngineState(claimed));
      const sent = await sendOutbound(deps.db, {
        tenantId: claimed.tenantId,
        conversationId: claimed.id,
        phoneHash: effectivePhoneHashForShipment(shipment, appEncKey),
        sender: "bot",
        body: rem.text,
        templateKey: rem.template_key,
        now: claimNow,
      });

      if (sent.sent) {
        reminders += 1;
        await deps.db
          .insert(timelineEvents)
          .values({
            tenantId: claimed.tenantId,
            shipmentId: claimed.shipmentId,
            conversationId: claimed.id,
            type: "reminder_sent",
            actor: "system",
            summary: "Sent automated reminder",
            dedupeKey: `reminder:${claimed.id}`,
            createdAt: claimNow,
          })
          .onConflictDoNothing({ target: timelineEvents.dedupeKey });
      }
    }

    // 2. Escalate unanswered conversations past escalate_at (primary tenant web conversations only)
    const escalateNow = now();
    const escalateCandidates = await deps.db
      .select({ id: conversations.id })
      .from(conversations)
      .innerJoin(tenants, eq(conversations.tenantId, tenants.id))
      .where(
        and(
          eq(tenants.isPrimary, true),
          eq(conversations.channel, "web"),
          inArray(conversations.state, ["AWAITING_REPLY", "COLLECTING"]),
          eq(conversations.mode, "ai"),
          isNotNull(conversations.reminderSentAt),
          isNull(conversations.lastInboundAt),
          lte(conversations.escalateAt, escalateNow),
        ),
      )
      .limit(25);

    for (const candidate of escalateCandidates) {
      if (now().getTime() >= deadlineMs - 10_000) break;

      const stepNow = now();
      const [escalated] = await deps.db
        .update(conversations)
        .set({
          state: "ESCALATED",
          escalationReason: "no_reply",
          version: sql`${conversations.version} + 1`,
        })
        .where(
          and(
            eq(conversations.id, candidate.id),
            inArray(conversations.state, ["AWAITING_REPLY", "COLLECTING"]),
            eq(conversations.mode, "ai"),
            isNotNull(conversations.reminderSentAt),
            isNull(conversations.lastInboundAt),
            lte(conversations.escalateAt, stepNow),
          ),
        )
        .returning();

      if (!escalated) continue;
      escalations += 1;

      await deps.db
        .insert(timelineEvents)
        .values({
          tenantId: escalated.tenantId,
          shipmentId: escalated.shipmentId,
          conversationId: escalated.id,
          type: "conversation_escalated",
          actor: "system",
          summary: "Escalated after unanswered reminder",
          dedupeKey: `escalated_noreply:${escalated.id}`,
          createdAt: stepNow,
        })
        .onConflictDoNothing({ target: timelineEvents.dedupeKey });
    }

    // 3. Pending opt-outs for primary tenant (phone-level for real numbers + shipment-scoped for placeholder numbers)
    const phoneOptedOutRows = await deps.db
      .select({
        tenantId: optOuts.tenantId,
        conversationId: optOuts.conversationId,
        shipmentId: shipments.id,
        awb: shipments.awb,
        phoneEnc: shipments.phoneEnc,
        ndrEventId: ndrEvents.id,
        apiKeyEnc: tenants.apiKeyEnc,
      })
      .from(optOuts)
      .innerJoin(tenants, eq(optOuts.tenantId, tenants.id))
      .innerJoin(
        shipments,
        and(eq(shipments.tenantId, optOuts.tenantId), eq(shipments.phoneHash, optOuts.phoneHash)),
      )
      .innerJoin(ndrEvents, eq(ndrEvents.shipmentId, shipments.id))
      .where(eq(tenants.isPrimary, true))
      .limit(20);

    const convOptedOutRows = await deps.db
      .select({
        tenantId: conversations.tenantId,
        conversationId: conversations.id,
        shipmentId: shipments.id,
        awb: shipments.awb,
        ndrEventId: conversations.ndrEventId,
        apiKeyEnc: tenants.apiKeyEnc,
      })
      .from(conversations)
      .innerJoin(tenants, eq(conversations.tenantId, tenants.id))
      .innerJoin(shipments, eq(conversations.shipmentId, shipments.id))
      .where(
        and(
          eq(tenants.isPrimary, true),
          eq(conversations.channel, "web"),
          eq(conversations.state, "OPTED_OUT"),
        ),
      )
      .limit(20);

    const seenOptOutNdrIds = new Set<string>();
    const optedOutRows: Array<{
      tenantId: string;
      conversationId: string | null;
      shipmentId: string;
      awb: string;
      ndrEventId: string;
      apiKeyEnc: string;
    }> = [];

    for (const row of phoneOptedOutRows) {
      if (row.phoneEnc) {
        try {
          if (isSharedPlaceholderPhone(decryptSecret(row.phoneEnc, appEncKey))) {
            continue;
          }
        } catch {
          // ignore decrypt errors
        }
      }
      if (!seenOptOutNdrIds.has(row.ndrEventId)) {
        seenOptOutNdrIds.add(row.ndrEventId);
        optedOutRows.push(row);
      }
    }
    for (const row of convOptedOutRows) {
      if (!seenOptOutNdrIds.has(row.ndrEventId)) {
        seenOptOutNdrIds.add(row.ndrEventId);
        optedOutRows.push(row);
      }
    }

    for (const row of optedOutRows) {
      if (now().getTime() >= deadlineMs - 8_000) break;

      const [existingOp] = await deps.db
        .select({ id: tmsOperations.id })
        .from(tmsOperations)
        .where(
          and(
            eq(tmsOperations.ndrEventId, row.ndrEventId),
            eq(tmsOperations.opClass, "opt_out"),
            ne(tmsOperations.status, "failed"),
          ),
        )
        .limit(1);

      if (existingOp) continue;

      try {
        const apiKey = decryptSecret(row.apiKeyEnc, appEncKey);
        const res = await executeOperation(
          { db: deps.db, tms: deps.tms, now, sleep: deps.sleep },
          {
            tenantId: row.tenantId,
            shipmentId: row.shipmentId,
            ndrEventId: row.ndrEventId,
            awb: row.awb,
            conversationId: row.conversationId,
            apiKey,
            opType: "opt_out",
            payload: {},
            requestedBy: "system",
          },
        );
        if (res.status === "succeeded" && !res.deduped) {
          reconciled += 1;
        }
      } catch (err) {
        log.warn("tick_opt_out_failed", {
          tenantId: row.tenantId,
          shipmentId: row.shipmentId,
          ...extractSafeErrorFields(err),
        });
      }
    }

    // 4. Reconcile unknown and stale in_flight (>60 s) / stuck pending (>60 s) operations
    const reconcileNow = now();
    const staleCutoff = new Date(reconcileNow.getTime() - STALE_IN_FLIGHT_MS);
    const opsToReconcile = await deps.db
      .select({
        op: tmsOperations,
        awb: shipments.awb,
        phoneHash: shipments.phoneHash,
        phoneEnc: shipments.phoneEnc,
        apiKeyEnc: tenants.apiKeyEnc,
      })
      .from(tmsOperations)
      .innerJoin(shipments, eq(tmsOperations.shipmentId, shipments.id))
      .innerJoin(tenants, eq(tmsOperations.tenantId, tenants.id))
      .where(
        or(
          and(
            eq(tmsOperations.status, "unknown"),
            or(isNull(tmsOperations.nextRetryAt), lte(tmsOperations.nextRetryAt, reconcileNow)),
          ),
          and(
            inArray(tmsOperations.status, ["in_flight", "pending"]),
            lt(tmsOperations.updatedAt, staleCutoff),
          ),
        ),
      )
      .limit(20);

    for (const item of opsToReconcile) {
      if (now().getTime() >= deadlineMs - 8_000) break;

      const op = item.op;
      const stepNow = now();
      const opAgeMs = op.createdAt ? stepNow.getTime() - op.createdAt.getTime() : 0;

      // Section 6.1 Step 8: after 30 minutes -> escalate to human queue (opt_out retries until done per F7)
      if (opAgeMs > RECONCILE_ESCALATION_AGE_MS && op.opType !== "opt_out") {
        await deps.db
          .update(tmsOperations)
          .set({ status: "failed", lastError: "RECONCILE_TIMEOUT_30M", updatedAt: stepNow })
          .where(eq(tmsOperations.id, op.id));

        if (op.conversationId) {
          await deps.db
            .update(conversations)
            .set({
              state: "HUMAN",
              escalationReason: "tms_unverifiable_30m",
              version: sql`${conversations.version} + 1`,
            })
            .where(
              and(
                eq(conversations.id, op.conversationId),
                inArray(conversations.state, ["EXECUTING", "CONFIRMING", "COLLECTING", "AWAITING_REPLY"]),
              ),
            );
        }

        await deps.db
          .insert(timelineEvents)
          .values({
            tenantId: op.tenantId,
            shipmentId: op.shipmentId,
            conversationId: op.conversationId,
            type: "tms_op_escalated",
            actor: "system",
            summary: `Escalated ${op.opType} after 30m reconciliation timeout`,
            dedupeKey: `op_escalated:${op.id}`,
            createdAt: stepNow,
          })
          .onConflictDoNothing({ target: timelineEvents.dedupeKey });

        escalations += 1;
        continue;
      }

      try {
        const apiKey = decryptSecret(item.apiKeyEnc, appEncKey);
        const recRes = await reconcileOperation(
          { db: deps.db, tms: deps.tms, now, sleep: deps.sleep },
          op.id,
          item.awb,
          apiKey,
        );

        if (recRes.status === "succeeded" && !recRes.deduped) {
          reconciled += 1;

          // Send verified "done" reply if conversation was awaiting verification
          if (op.conversationId && op.opType !== "opt_out") {
            const [conv] = await deps.db
              .select()
              .from(conversations)
              .where(eq(conversations.id, op.conversationId))
              .limit(1);

            if (conv && (conv.state === "EXECUTING" || conv.state === "CONFIRMING")) {
              const postNow = now();
              const engineState = dbConvToEngineState(conv);
              if (!engineState.pending_action && op.opType === "reattempt") {
                const p = op.payload as { date?: string; slot?: string; note?: string };
                if (p.date && p.slot) {
                  engineState.pending_action = {
                    type: "reattempt",
                    payload: {
                      date: p.date,
                      slot: p.slot as "morning" | "afternoon" | "evening",
                      note: p.note ?? "",
                    },
                  };
                }
              }
              const verified = renderVerifiedReply(
                engineState,
                op.opType as Exclude<TmsOpType, "opt_out">,
              );

              const [resolvedConv] = await deps.db
                .update(conversations)
                .set({
                  state: verified.state.state,
                  outcome: verified.state.outcome,
                  pendingAction: null,
                  resolvedAt: postNow,
                  version: sql`${conversations.version} + 1`,
                })
                .where(
                  and(
                    eq(conversations.id, conv.id),
                    inArray(conversations.state, ["EXECUTING", "CONFIRMING"]),
                  ),
                )
                .returning();

              if (resolvedConv) {
                await sendOutbound(deps.db, {
                  tenantId: conv.tenantId,
                  conversationId: conv.id,
                  phoneHash: effectivePhoneHashForShipment(item, appEncKey),
                  sender: "bot",
                  body: verified.reply.text,
                  templateKey: verified.reply.template_key,
                  now: postNow,
                });
              }
            }
          }
        }
      } catch (err) {
        log.warn("tick_reconcile_failed", {
          tenantId: op.tenantId,
          operationId: op.id,
          ...extractSafeErrorFields(err),
        });
      }
    }

    // 5. Bounded sync pages for primary tenant
    if (now().getTime() < deadlineMs - 8_000) {
      const primaryTenant = await ensurePrimaryTenant(deps.db, {
        tmsApiKey: deps.tmsApiKey,
        appEncKey,
        now,
      });

      if (primaryTenant) {
        const syncRes = await syncNdrPages(
          {
            db: deps.db,
            tms: deps.tms,
            now,
            appEncKey,
            hashPepper,
            reminderDelayMinutes,
            escalateAfterMinutes,
          },
          primaryTenant,
          {
            maxPages: deps.maxSyncPages ?? 5,
            deadlineMs: deadlineMs - 2_000,
          },
        );
        pages = syncRes.pagesProcessed;
      }
    }

    log.info("tick_completed", {
      count: reminders + escalations + reconciled + pages,
      ms: now().getTime() - startedMs,
      ok: true,
    });

    return { reminders, escalations, reconciled, pages };
  } finally {
    await lock.release();
  }
}
