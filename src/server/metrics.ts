import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import {
  conversations,
  llmCalls,
  ndrEvents,
  shipments,
  tmsOperations,
} from "@/db/schema";
import { getPrimarySyncStatus } from "@/tms/sync";

export interface MetricsFilter {
  from?: Date | null;
  to?: Date | null;
  brand?: string | null;
}

export async function getConsoleMetrics(db: DbClient, filter: MetricsFilter = {}) {
  const convConds = [];
  const ndrConds = [];
  const opConds = [];
  const llmConds = [];

  if (filter.from) {
    convConds.push(gte(conversations.createdAt, filter.from));
    ndrConds.push(gte(ndrEvents.createdAt, filter.from));
    opConds.push(gte(tmsOperations.createdAt, filter.from));
    llmConds.push(gte(llmCalls.createdAt, filter.from));
  }
  if (filter.to) {
    convConds.push(lte(conversations.createdAt, filter.to));
    ndrConds.push(lte(ndrEvents.createdAt, filter.to));
    opConds.push(lte(tmsOperations.createdAt, filter.to));
    llmConds.push(lte(llmCalls.createdAt, filter.to));
  }
  if (filter.brand) {
    convConds.push(eq(shipments.brand, filter.brand));
    ndrConds.push(eq(shipments.brand, filter.brand));
    opConds.push(eq(shipments.brand, filter.brand));
  }

  // Core SQL aggregates over conversations (F11 definitions)
  const convWhere = convConds.length > 0 ? and(...convConds) : undefined;
  const [convAgg] = await db
    .select({
      contacted: sql<number>`count(*) filter (where ${conversations.firstOutboundAt} is not null)::int`,
      replied: sql<number>`count(*) filter (where ${conversations.lastInboundAt} is not null)::int`,
      escalated: sql<number>`count(*) filter (where ${conversations.state} in ('ESCALATED','HUMAN'))::int`,
      medianResolveSec: sql<number | null>`percentile_cont(0.5) within group (order by extract(epoch from (${conversations.resolvedAt} - ${conversations.firstOutboundAt}))) filter (where ${conversations.resolvedAt} is not null and ${conversations.firstOutboundAt} is not null)`,
    })
    .from(conversations)
    .innerJoin(shipments, eq(conversations.shipmentId, shipments.id))
    .where(convWhere);

  const ndrWhere = ndrConds.length > 0 ? and(...ndrConds) : undefined;
  const [ndrAgg] = await db
    .select({
      totalNdrs: sql<number>`count(*)::int`,
    })
    .from(ndrEvents)
    .innerJoin(shipments, eq(ndrEvents.shipmentId, shipments.id))
    .where(ndrWhere);

  const opWhere = opConds.length > 0 ? and(...opConds) : undefined;
  const [opAgg] = await db
    .select({
      confirmedOps: sql<number>`count(*) filter (where ${tmsOperations.opType} in ('reattempt','address','payment_mode','rto') and ${tmsOperations.status} <> 'failed')::int`,
      resolvedOps: sql<number>`count(distinct ${tmsOperations.ndrEventId}) filter (where ${tmsOperations.opType} in ('reattempt','address','payment_mode','rto') and ${tmsOperations.status} = 'succeeded')::int`,
      rescuedOps: sql<number>`count(distinct ${tmsOperations.ndrEventId}) filter (where ${tmsOperations.opType} in ('reattempt','address','payment_mode') and ${tmsOperations.status} = 'succeeded')::int`,
      rtoConfirmed: sql<number>`count(distinct ${tmsOperations.ndrEventId}) filter (where ${tmsOperations.opType} = 'rto' and ${tmsOperations.status} = 'succeeded')::int`,
      unknownWrites: sql<number>`count(*) filter (where ${tmsOperations.status} = 'unknown')::int`,
    })
    .from(tmsOperations)
    .innerJoin(shipments, eq(tmsOperations.shipmentId, shipments.id))
    .where(opWhere);

  // Reason breakdown SQL
  const byReasonRows = await db
    .select({
      reasonCode: ndrEvents.reasonCode,
      total: sql<number>`count(distinct ${ndrEvents.id})::int`,
      contacted: sql<number>`count(distinct ${conversations.id}) filter (where ${conversations.firstOutboundAt} is not null)::int`,
      rescued: sql<number>`count(distinct ${tmsOperations.ndrEventId}) filter (where ${tmsOperations.opType} in ('reattempt','address','payment_mode') and ${tmsOperations.status} = 'succeeded')::int`,
      rto: sql<number>`count(distinct ${tmsOperations.ndrEventId}) filter (where ${tmsOperations.opType} = 'rto' and ${tmsOperations.status} = 'succeeded')::int`,
      escalated: sql<number>`count(distinct ${conversations.id}) filter (where ${conversations.state} in ('ESCALATED','HUMAN'))::int`,
    })
    .from(ndrEvents)
    .innerJoin(shipments, eq(ndrEvents.shipmentId, shipments.id))
    .leftJoin(conversations, eq(conversations.ndrEventId, ndrEvents.id))
    .leftJoin(tmsOperations, eq(tmsOperations.ndrEventId, ndrEvents.id))
    .where(ndrWhere)
    .groupBy(ndrEvents.reasonCode)
    .orderBy(desc(sql`count(distinct ${ndrEvents.id})`));

  // Writes needing attention
  const attentionRows = await db
    .select({
      id: tmsOperations.id,
      shipmentId: tmsOperations.shipmentId,
      awb: shipments.awb,
      brand: shipments.brand,
      opType: tmsOperations.opType,
      status: tmsOperations.status,
      attempts: tmsOperations.attempts,
      lastError: tmsOperations.lastError,
      updatedAt: tmsOperations.updatedAt,
    })
    .from(tmsOperations)
    .innerJoin(shipments, eq(tmsOperations.shipmentId, shipments.id))
    .where(
      filter.brand
        ? and(inArray(tmsOperations.status, ["unknown", "failed"]), eq(shipments.brand, filter.brand))
        : inArray(tmsOperations.status, ["unknown", "failed"]),
    )
    .orderBy(desc(tmsOperations.updatedAt))
    .limit(20);

  // LLM tokens & INR cost SQL aggregate
  const [llmAgg] = await db
    .select({
      calls: sql<number>`count(*)::int`,
      inputTokens: sql<number>`coalesce(sum(${llmCalls.inputTokens}), 0)::int`,
      outputTokens: sql<number>`coalesce(sum(${llmCalls.outputTokens}), 0)::int`,
    })
    .from(llmCalls)
    .where(llmConds.length > 0 ? and(...llmConds) : undefined);

  const contacted = convAgg?.contacted ?? 0;
  const resolved = opAgg?.resolvedOps ?? 0;
  const rescued = opAgg?.rescuedOps ?? 0;
  const rescuedPct = contacted === 0 ? null : Number(((rescued / contacted) * 100).toFixed(1));
  const medianResolveSec =
    convAgg?.medianResolveSec !== null && convAgg?.medianResolveSec !== undefined
      ? Math.round(Number(convAgg.medianResolveSec))
      : null;

  const inputTokens = llmAgg?.inputTokens ?? 0;
  const outputTokens = llmAgg?.outputTokens ?? 0;
  const totalCostInr = Number(
    (((inputTokens * 0.075 + outputTokens * 0.3) / 1_000_000) * 86).toFixed(4),
  );
  const costPerRescueInr = rescued === 0 ? null : Number((totalCostInr / rescued).toFixed(4));

  const syncHealth = await getPrimarySyncStatus(db);

  return {
    contacted,
    resolved,
    rescued,
    rescuedPct,
    medianResolveSec,
    rtoConfirmed: opAgg?.rtoConfirmed ?? 0,
    escalated: convAgg?.escalated ?? 0,
    unknownWrites: opAgg?.unknownWrites ?? 0,
    funnel: {
      totalNdrs: ndrAgg?.totalNdrs ?? 0,
      contacted,
      replied: convAgg?.replied ?? 0,
      confirmed: opAgg?.confirmedOps ?? 0,
      verified: resolved,
    },
    byReason: byReasonRows,
    writesNeedingAttention: attentionRows.map((w) => ({
      ...w,
      updatedAt: w.updatedAt?.toISOString() ?? null,
    })),
    llm: {
      calls: llmAgg?.calls ?? 0,
      inputTokens,
      outputTokens,
      totalCostInr,
      costPerRescueInr,
    },
    syncHealth,
  };
}
