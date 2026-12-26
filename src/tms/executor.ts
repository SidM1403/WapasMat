import { randomUUID } from "node:crypto";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { ndrEvents, shipments, timelineEvents, tmsOperations } from "@/db/schema";
import { log } from "@/server/log";
import { markTenantBlockedUntil } from "./limiter";
import {
  addressPayloadSchema,
  type AddressPayload,
  getOpClass,
  optOutPayloadSchema,
  type OptOutPayload,
  paymentModePayloadSchema,
  type PaymentModePayload,
  reattemptPayloadSchema,
  type ReattemptPayload,
  rtoPayloadSchema,
  type RtoPayload,
  TmsAmbiguousError,
  TmsAuthError,
  type TmsClient,
  TmsDefinitiveError,
  type TmsOpType,
  TmsRateLimitError,
  type TmsRequestContext,
  type TmsShipment,
  type TmsWriteResponse,
} from "./schemas";

const DEFAULT_TURN_BUDGET_MS = 40_000;
const DEFAULT_MAX_SENDS = 4;
const DEFAULT_STALE_IN_FLIGHT_MS = 60_000;
const RECONCILE_RETRY_DELAY_MS = 15_000;

export type TmsOperationRow = typeof tmsOperations.$inferSelect;

export interface OperationAttemptEntry {
  attempt: number;
  at: string;
  httpStatus: number;
  outcome: "2xx" | "rate_limit" | "ambiguous" | "definitive_fail" | "auth_fail" | "verified_get";
  code?: string;
  replay?: boolean;
}

export class OperationPayloadConflictError extends Error {
  constructor(message = "An active TMS operation already exists with a different payload") {
    super(message);
    this.name = "OperationPayloadConflictError";
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const entries = keys
    .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`);
  return `{${entries.join(",")}}`;
}

export function validateOpPayload(opType: TmsOpType, payload: unknown): Record<string, unknown> {
  switch (opType) {
    case "reattempt":
      return reattemptPayloadSchema.parse(payload);
    case "address":
      return addressPayloadSchema.parse(payload);
    case "payment_mode":
      return paymentModePayloadSchema.parse(payload);
    case "rto":
      return rtoPayloadSchema.parse(payload);
    case "opt_out":
      return optOutPayloadSchema.parse(payload);
  }
}

/**
 * Verifies the intended TMS side effect by comparing shipment fields (since address,
 * payment-mode, and opt-out leave shipment.status as "NDR").
 */
export function effectPresent(
  opType: TmsOpType,
  payload: unknown,
  shipment: TmsShipment,
): boolean {
  switch (opType) {
    case "reattempt": {
      const p = payload as ReattemptPayload;
      return (
        shipment.status === "REATTEMPT_SCHEDULED" &&
        shipment.next_attempt?.date === p.date &&
        shipment.next_attempt?.slot === p.slot
      );
    }
    case "rto": {
      return shipment.status === "RTO_CONFIRMED";
    }
    case "address": {
      const p = payload as AddressPayload;
      const fieldsMatch =
        shipment.address.line1 === p.line1 &&
        shipment.address.city === p.city &&
        shipment.address.pincode === p.pincode &&
        (!p.landmark || shipment.address.landmark === p.landmark);
      const hasAddressEvent = shipment.timeline.some((entry) => entry.event === "ADDRESS_UPDATED");
      return fieldsMatch && hasAddressEvent;
    }
    case "payment_mode": {
      return shipment.payment_mode === "PREPAID_PENDING" && Boolean(shipment.payment_link);
    }
    case "opt_out": {
      return shipment.opted_out === true;
    }
  }
}

async function dispatchWrite(
  tms: TmsClient,
  ctx: TmsRequestContext,
  awb: string,
  opType: TmsOpType,
  payload: Record<string, unknown>,
  idempotencyKey: string,
): Promise<{ data: TmsWriteResponse; status: number; replay: boolean }> {
  let res: { data: TmsWriteResponse; meta: { status: number; idempotentReplay: boolean } };
  switch (opType) {
    case "reattempt":
      res = await tms.postReattempt(ctx, awb, payload as ReattemptPayload, idempotencyKey);
      break;
    case "address":
      res = await tms.postAddress(ctx, awb, payload as AddressPayload, idempotencyKey);
      break;
    case "payment_mode":
      res = await tms.postPaymentMode(ctx, awb, payload as PaymentModePayload, idempotencyKey);
      break;
    case "rto":
      res = await tms.postRto(ctx, awb, payload as RtoPayload, idempotencyKey);
      break;
    case "opt_out":
      res = await tms.postOptOut(ctx, awb, payload as OptOutPayload, idempotencyKey);
      break;
  }
  return { data: res.data, status: res.meta.status, replay: res.meta.idempotentReplay };
}

export interface ExecutorDeps {
  db: DbClient;
  tms: TmsClient;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  turnBudgetMs?: number;
  maxSendAttempts?: number;
  staleInFlightMs?: number;
  pollIntervalMs?: number;
  newIdempotencyKey?: () => string;
}

export interface ExecuteOperationInput {
  tenantId: string;
  shipmentId: string;
  ndrEventId: string;
  awb: string;
  conversationId?: string | null;
  apiKey: string;
  opType: TmsOpType;
  payload: unknown;
  requestedBy: string;
  simulateLostResponseOnce?: boolean;
}

export interface ExecuteOperationResult {
  status: "succeeded" | "unknown" | "failed";
  operation: TmsOperationRow;
  verified: boolean;
  deduped: boolean;
  errorCode?: string;
  errorMessage?: string;
}

async function appendTimeline(
  db: DbClient,
  row: {
    tenantId: string;
    shipmentId: string;
    conversationId: string | null;
    type: string;
    actor: string;
    summary: string;
    data?: Record<string, unknown>;
    dedupeKey: string;
  },
): Promise<void> {
  await db
    .insert(timelineEvents)
    .values({
      tenantId: row.tenantId,
      shipmentId: row.shipmentId,
      conversationId: row.conversationId,
      type: row.type,
      actor: row.actor,
      summary: row.summary,
      data: row.data ?? null,
      dedupeKey: row.dedupeKey,
    })
    .onConflictDoNothing({ target: timelineEvents.dedupeKey });
}

async function markOperationSucceeded(
  db: DbClient,
  op: TmsOperationRow,
  attemptLog: OperationAttemptEntry[],
  now: Date,
  shipment: TmsShipment,
): Promise<TmsOperationRow> {
  const [updated] = await db
    .update(tmsOperations)
    .set({
      status: "succeeded",
      attemptLog,
      lastError: null,
      nextRetryAt: null,
      verifiedAt: now,
      updatedAt: now,
    })
    .where(eq(tmsOperations.id, op.id))
    .returning();

  await db
    .update(shipments)
    .set({
      tmsStatus: shipment.status,
      paymentMode: shipment.payment_mode,
      syncedAt: now,
    })
    .where(eq(shipments.id, op.shipmentId));

  if (op.opType === "reattempt" || op.opType === "rto") {
    await db
      .update(ndrEvents)
      .set({ status: "closed" })
      .where(eq(ndrEvents.id, op.ndrEventId));
  }

  await appendTimeline(db, {
    tenantId: op.tenantId,
    shipmentId: op.shipmentId,
    conversationId: op.conversationId,
    type: "tms_op_verified",
    actor: "tms_executor",
    summary: `Verified ${op.opType} in TMS (${shipment.status})`,
    data: { operationId: op.id, opType: op.opType, tmsStatus: shipment.status },
    dedupeKey: `op_verified:${op.id}`,
  });

  log.info("tms_op_verified", {
    tenantId: op.tenantId,
    shipmentId: op.shipmentId,
    ndrEventId: op.ndrEventId,
    conversationId: op.conversationId ?? undefined,
    operationId: op.id,
    opType: op.opType,
    attempts: updated?.attempts ?? op.attempts,
    ok: true,
  });

  return updated ?? op;
}

async function waitForOwnerResult(
  deps: ExecutorDeps,
  opId: string,
  startedMs: number,
  turnBudgetMs: number,
  pollIntervalMs: number,
  staleInFlightMs: number,
  now: () => Date,
  sleep: (ms: number) => Promise<void>,
): Promise<{ done: true; result: ExecuteOperationResult } | { done: false; latest: TmsOperationRow }> {
  while (now().getTime() - startedMs < turnBudgetMs) {
    await sleep(pollIntervalMs);
    const [latest] = await deps.db
      .select()
      .from(tmsOperations)
      .where(eq(tmsOperations.id, opId))
      .limit(1);
    if (!latest) {
      throw new Error(`Operation ${opId} disappeared`);
    }
    if (latest.status === "succeeded") {
      return {
        done: true,
        result: { status: "succeeded", operation: latest, verified: true, deduped: true },
      };
    }
    if (latest.status === "failed") {
      return {
        done: true,
        result: {
          status: "failed",
          operation: latest,
          verified: false,
          deduped: true,
          errorCode: latest.lastError ?? "FAILED",
        },
      };
    }
    const isStale =
      latest.status === "in_flight" &&
      now().getTime() - (latest.updatedAt?.getTime() ?? 0) > staleInFlightMs;
    if (latest.status === "pending" || latest.status === "unknown" || isStale) {
      return { done: false, latest };
    }
  }
  const [finalRow] = await deps.db
    .select()
    .from(tmsOperations)
    .where(eq(tmsOperations.id, opId))
    .limit(1);
  return {
    done: true,
    result: { status: "unknown", operation: finalRow!, verified: false, deduped: true },
  };
}

async function runOperationLoop(
  deps: ExecutorDeps,
  initialOp: TmsOperationRow,
  awb: string,
  apiKey: string,
  simulateLostResponseOnce = false,
): Promise<ExecuteOperationResult> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const turnBudgetMs = deps.turnBudgetMs ?? DEFAULT_TURN_BUDGET_MS;
  const maxSendAttempts = deps.maxSendAttempts ?? DEFAULT_MAX_SENDS;
  const staleInFlightMs = deps.staleInFlightMs ?? DEFAULT_STALE_IN_FLIGHT_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? 25;

  const startedMs = now().getTime();
  let op = initialOp;
  const ctx: TmsRequestContext = { tenantId: op.tenantId, apiKey, kind: "write" };
  const opType = op.opType as TmsOpType;
  const payload = op.payload as Record<string, unknown>;
  let simulateDropPending = simulateLostResponseOnce;

  let claimed: TmsOperationRow | undefined;
  let prevStatus = op.status;
  let wasStaleInFlight = false;

  while (now().getTime() - startedMs < turnBudgetMs) {
    const claimNow = now();
    wasStaleInFlight =
      op.status === "in_flight" &&
      claimNow.getTime() - (op.updatedAt?.getTime() ?? 0) > staleInFlightMs;

    if (op.status === "pending" || op.status === "unknown" || wasStaleInFlight) {
      prevStatus = op.status;
      const prevUpdatedAt = op.updatedAt;
      const [row] = await deps.db
        .update(tmsOperations)
        .set({ status: "in_flight", updatedAt: claimNow })
        .where(
          and(
            eq(tmsOperations.id, op.id),
            inArray(tmsOperations.status, ["pending", "unknown", "in_flight"]),
            prevUpdatedAt ? eq(tmsOperations.updatedAt, prevUpdatedAt) : eq(tmsOperations.id, op.id),
          ),
        )
        .returning();
      if (row) {
        claimed = row;
        break;
      }
    }

    const waited = await waitForOwnerResult(
      deps,
      op.id,
      startedMs,
      turnBudgetMs,
      pollIntervalMs,
      staleInFlightMs,
      now,
      sleep,
    );
    if (waited.done) {
      return waited.result;
    }
    op = waited.latest;
  }

  if (!claimed) {
    return { status: "unknown", operation: op, verified: false, deduped: true };
  }
  op = claimed;

  const attemptLog: OperationAttemptEntry[] = Array.isArray(op.attemptLog)
    ? [...(op.attemptLog as OperationAttemptEntry[])]
    : [];

  // Section 6.1 Step 5: If a prior POST may have happened (attempts > 0 or recovering),
  // ALWAYS GET shipment BEFORE resending!
  if (op.attempts > 0 || prevStatus === "unknown" || wasStaleInFlight) {
    try {
      const { data: shipment } = await deps.tms.getShipment(ctx, awb);
      if (effectPresent(opType, payload, shipment)) {
        attemptLog.push({
          attempt: op.attempts,
          at: now().toISOString(),
          httpStatus: 200,
          outcome: "verified_get",
        });
        const succeeded = await markOperationSucceeded(deps.db, op, attemptLog, now(), shipment);
        return { status: "succeeded", operation: succeeded, verified: true, deduped: false };
      }
    } catch {
      // GET failed; proceed to resend loop using same idempotencyKey and payload.
    }
  }

  while (op.attempts < maxSendAttempts && now().getTime() - startedMs < turnBudgetMs) {
    const sendTime = now();
    const [incremented] = await deps.db
      .update(tmsOperations)
      .set({
        status: "in_flight",
        attempts: op.attempts + 1,
        updatedAt: sendTime,
      })
      .where(eq(tmsOperations.id, op.id))
      .returning();
    op = incremented ?? { ...op, attempts: op.attempts + 1 };

    try {
      const res = await dispatchWrite(deps.tms, ctx, awb, opType, payload, op.idempotencyKey);

      if (simulateDropPending) {
        simulateDropPending = false;
        await appendTimeline(deps.db, {
          tenantId: op.tenantId,
          shipmentId: op.shipmentId,
          conversationId: op.conversationId,
          type: "tms_op_simulated_drop",
          actor: "simulation",
          summary: `Simulated dropped response after ${opType} POST`,
          data: { operationId: op.id },
          dedupeKey: `op_sim_drop:${op.id}:${op.attempts}`,
        });
        throw new TmsAmbiguousError(0, "Simulated lost response");
      }

      attemptLog.push({
        attempt: op.attempts,
        at: now().toISOString(),
        httpStatus: res.status,
        outcome: "2xx",
        replay: res.replay,
      });

      // Step 4: Verify effect with GET before reporting success.
      const { data: shipment } = await deps.tms.getShipment(ctx, awb);
      if (effectPresent(opType, payload, shipment)) {
        const succeeded = await markOperationSucceeded(deps.db, op, attemptLog, now(), shipment);
        return { status: "succeeded", operation: succeeded, verified: true, deduped: false };
      }

      const [unknownRow] = await deps.db
        .update(tmsOperations)
        .set({
          status: "unknown",
          attemptLog,
          lastError: "EFFECT_NOT_PRESENT_AFTER_2XX",
          nextRetryAt: new Date(now().getTime() + RECONCILE_RETRY_DELAY_MS),
          updatedAt: now(),
        })
        .where(eq(tmsOperations.id, op.id))
        .returning();
      return { status: "unknown", operation: unknownRow ?? op, verified: false, deduped: false };
    } catch (err) {
      if (err instanceof TmsDefinitiveError || err instanceof TmsAuthError) {
        const outcome = err instanceof TmsAuthError ? "auth_fail" : "definitive_fail";
        attemptLog.push({
          attempt: op.attempts,
          at: now().toISOString(),
          httpStatus: err.status,
          outcome,
          code: err.code,
        });
        const errorTag = `${err.status}:${err.code ?? outcome}`;
        const [failedRow] = await deps.db
          .update(tmsOperations)
          .set({
            status: "failed",
            attemptLog,
            lastError: errorTag,
            nextRetryAt: null,
            updatedAt: now(),
          })
          .where(eq(tmsOperations.id, op.id))
          .returning();

        await appendTimeline(deps.db, {
          tenantId: op.tenantId,
          shipmentId: op.shipmentId,
          conversationId: op.conversationId,
          type: "tms_op_failed",
          actor: "tms_executor",
          summary: `${op.opType} rejected by TMS (${errorTag})`,
          data: { operationId: op.id, status: err.status, code: err.code },
          dedupeKey: `op_failed:${op.id}`,
        });

        log.warn("tms_op_failed", {
          tenantId: op.tenantId,
          shipmentId: op.shipmentId,
          operationId: op.id,
          opType: op.opType,
          httpStatus: err.status,
          errorCode: err.code,
        });

        return {
          status: "failed",
          operation: failedRow ?? op,
          verified: false,
          deduped: false,
          errorCode: err.code,
          errorMessage: err.message,
        };
      }

      if (err instanceof TmsRateLimitError) {
        attemptLog.push({
          attempt: op.attempts,
          at: now().toISOString(),
          httpStatus: 429,
          outcome: "rate_limit",
          code: "RATE_LIMITED",
        });
        await markTenantBlockedUntil(deps.db, op.tenantId, err.retryAfterSec, now());
        const waitMs = err.retryAfterSec * 1000;
        const remaining = turnBudgetMs - (now().getTime() - startedMs);
        if (op.attempts < maxSendAttempts && waitMs < remaining) {
          await sleep(waitMs);
          continue;
        }
        const [unknownRow] = await deps.db
          .update(tmsOperations)
          .set({
            status: "unknown",
            attemptLog,
            lastError: "429:RATE_LIMITED",
            nextRetryAt: new Date(now().getTime() + waitMs),
            updatedAt: now(),
          })
          .where(eq(tmsOperations.id, op.id))
          .returning();
        return { status: "unknown", operation: unknownRow ?? op, verified: false, deduped: false };
      }

      // Ambiguous (5xx, timeout, dropped response)
      const status = err instanceof TmsAmbiguousError ? err.status : 0;
      const code = err instanceof TmsAmbiguousError ? err.code : "AMBIGUOUS";
      attemptLog.push({
        attempt: op.attempts,
        at: now().toISOString(),
        httpStatus: status,
        outcome: "ambiguous",
        code,
      });

      const [markedUnknown] = await deps.db
        .update(tmsOperations)
        .set({
          status: "unknown",
          attemptLog,
          lastError: code ?? "AMBIGUOUS",
          updatedAt: now(),
        })
        .where(eq(tmsOperations.id, op.id))
        .returning();
      op = markedUnknown ?? op;

      // Section 6.1 Step 5: GET first before deciding to resend!
      try {
        const { data: shipment } = await deps.tms.getShipment(ctx, awb);
        if (effectPresent(opType, payload, shipment)) {
          attemptLog.push({
            attempt: op.attempts,
            at: now().toISOString(),
            httpStatus: 200,
            outcome: "verified_get",
          });
          const succeeded = await markOperationSucceeded(deps.db, op, attemptLog, now(), shipment);
          return { status: "succeeded", operation: succeeded, verified: true, deduped: false };
        }
      } catch {
        // GET also failed; fall through to resend if attempts/budget remain.
      }

      if (op.attempts < maxSendAttempts && now().getTime() - startedMs < turnBudgetMs) {
        await sleep(Math.min(250 * op.attempts, 1000));
      }
    }
  }

  const [finalUnknown] = await deps.db
    .update(tmsOperations)
    .set({
      status: "unknown",
      attemptLog,
      nextRetryAt: new Date(now().getTime() + RECONCILE_RETRY_DELAY_MS),
      updatedAt: now(),
    })
    .where(eq(tmsOperations.id, op.id))
    .returning();

  return { status: "unknown", operation: finalUnknown ?? op, verified: false, deduped: false };
}

/**
 * Persists an idempotent TMS operation before sending, verifies via GET,
 * and handles ambiguous failures without creating duplicate keys.
 */
export async function executeOperation(
  deps: ExecutorDeps,
  input: ExecuteOperationInput,
): Promise<ExecuteOperationResult> {
  const now = deps.now ?? (() => new Date());
  const newKey = deps.newIdempotencyKey ?? (() => randomUUID());
  const validatedPayload = validateOpPayload(input.opType, input.payload);
  const opClass = getOpClass(input.opType);
  const idempotencyKey = newKey();

  const { row, inserted } = await deps.db.transaction(async (tx) => {
    const [created] = await tx
      .insert(tmsOperations)
      .values({
        tenantId: input.tenantId,
        shipmentId: input.shipmentId,
        ndrEventId: input.ndrEventId,
        conversationId: input.conversationId ?? null,
        opType: input.opType,
        opClass,
        payload: validatedPayload,
        idempotencyKey,
        status: "pending",
        attempts: 0,
        attemptLog: [],
        requestedBy: input.requestedBy,
        createdAt: now(),
        updatedAt: now(),
      })
      .onConflictDoNothing()
      .returning();

    if (created) {
      await tx
        .insert(timelineEvents)
        .values({
          tenantId: input.tenantId,
          shipmentId: input.shipmentId,
          conversationId: input.conversationId ?? null,
          type: "tms_op_queued",
          actor: input.requestedBy,
          summary: `Queued ${input.opType} operation`,
          data: { operationId: created.id, opType: input.opType },
          dedupeKey: `op_queued:${created.id}`,
        })
        .onConflictDoNothing({ target: timelineEvents.dedupeKey });
      return { row: created, inserted: true };
    }

    const [existing] = await tx
      .select()
      .from(tmsOperations)
      .where(
        and(
          eq(tmsOperations.ndrEventId, input.ndrEventId),
          eq(tmsOperations.opClass, opClass),
          ne(tmsOperations.status, "failed"),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new Error("Concurrent TMS operation conflict resolution failed");
    }
    return { row: existing, inserted: false };
  });

  if (!inserted) {
    if (
      row.opType !== input.opType ||
      canonicalJson(row.payload) !== canonicalJson(validatedPayload)
    ) {
      throw new OperationPayloadConflictError(
        `Existing ${row.opClass} operation uses a different payload; refusing to reuse Idempotency-Key`,
      );
    }
    if (row.status === "succeeded") {
      return { status: "succeeded", operation: row, verified: true, deduped: true };
    }
  }

  return runOperationLoop(
    deps,
    row,
    input.awb,
    input.apiKey,
    Boolean(input.simulateLostResponseOnce),
  );
}

/**
 * Reconciles an existing `unknown` or stale `in_flight` (>60s) operation.
 */
export async function reconcileOperation(
  deps: ExecutorDeps,
  operationId: string,
  awb: string,
  apiKey: string,
): Promise<ExecuteOperationResult> {
  const [existing] = await deps.db
    .select()
    .from(tmsOperations)
    .where(eq(tmsOperations.id, operationId))
    .limit(1);

  if (!existing) {
    throw new Error(`Operation ${operationId} not found`);
  }
  if (existing.status === "succeeded") {
    return { status: "succeeded", operation: existing, verified: true, deduped: true };
  }
  if (existing.status === "failed") {
    return {
      status: "failed",
      operation: existing,
      verified: false,
      deduped: true,
      errorCode: existing.lastError ?? "FAILED",
    };
  }

  return runOperationLoop(deps, existing, awb, apiKey, false);
}
