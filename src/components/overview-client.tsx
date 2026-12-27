"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVisibilityPoll } from "./use-visibility-poll";

interface MetricsPayload {
  contacted: number;
  resolved: number;
  rescued: number;
  rescuedPct: number | null;
  medianResolveSec: number | null;
  rtoConfirmed: number;
  escalated: number;
  unknownWrites: number;
  funnel: {
    totalNdrs: number;
    contacted: number;
    replied: number;
    confirmed: number;
    verified: number;
  };
  byReason: Array<{
    reasonCode: string;
    total: number;
    contacted: number;
    rescued: number;
    rto: number;
    escalated: number;
  }>;
  writesNeedingAttention: Array<{
    id: string;
    shipmentId: string;
    awb: string;
    brand: string;
    opType: string;
    status: string;
    attempts: number;
    lastError: string | null;
    updatedAt: string | null;
  }>;
  llm: {
    calls: number;
    inputTokens: number;
    outputTokens: number;
    totalCostInr: number;
    costPerRescueInr: number | null;
  };
  syncHealth: {
    nextPage: number;
    running: boolean;
    lastCompletedAt: string | null;
    lastError: string | null;
  };
}

function formatDuration(sec: number | null): string {
  if (sec === null) return "No data yet";
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${m}m ${rem}s`;
}

export function OverviewClient({
  brands,
  initial,
}: {
  brands: string[];
  initial: MetricsPayload;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [brand, setBrand] = useState("");
  const [metrics, setMetrics] = useState<MetricsPayload>(initial);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const fetchMetrics = useCallback(async () => {
    try {
      const sp = new URLSearchParams();
      if (from) sp.set("from", new Date(`${from}T00:00:00+05:30`).toISOString());
      if (to) sp.set("to", new Date(`${to}T23:59:59+05:30`).toISOString());
      if (brand) sp.set("brand", brand);
      const resp = await fetch(`/api/metrics?${sp.toString()}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      setMetrics((await resp.json()) as MetricsPayload);
      setError(null);
    } catch {
      setError("Failed to refresh metrics — showing last known figures.");
    } finally {
      setLoading(false);
    }
  }, [from, to, brand]);

  const didMount = useRef(false);

  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true;
      return;
    }
    let active = true;
    const load = async () => {
      try {
        const sp = new URLSearchParams();
        if (from) sp.set("from", new Date(`${from}T00:00:00+05:30`).toISOString());
        if (to) sp.set("to", new Date(`${to}T23:59:59+05:30`).toISOString());
        if (brand) sp.set("brand", brand);
        const resp = await fetch(`/api/metrics?${sp.toString()}`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const payload = (await resp.json()) as MetricsPayload;
        if (active) {
          setMetrics(payload);
          setError(null);
        }
      } catch {
        if (active) {
          setError("Failed to refresh metrics — showing last known figures.");
        }
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [from, to, brand]);

  useVisibilityPoll(() => {
    void fetchMetrics();
  }, 5000);

  const funnelStages = [
    { label: "NDRs", val: metrics.funnel.totalNdrs },
    { label: "Contacted", val: metrics.funnel.contacted },
    { label: "Replied", val: metrics.funnel.replied },
    { label: "Confirmed", val: metrics.funnel.confirmed },
    { label: "Verified", val: metrics.funnel.verified },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--foreground)]">Overview</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Live SQL aggregates over Postgres rows · &ldquo;Rescued&rdquo; means a verified
            re-attempt, address, or prepaid action was recorded, not that the parcel was delivered.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            aria-label="From date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
          />
          <input
            type="date"
            aria-label="To date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
          />
          <select
            aria-label="Brand filter"
            value={brand}
            onChange={(e) => setBrand(e.target.value)}
            className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
          >
            <option value="">All brands</option>
            {brands.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void fetchMetrics()}
            disabled={loading}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh
          </Button>
        </div>
      </div>

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#C8362D]/40 bg-[#C8362D]/10 px-3 py-2 text-xs font-medium text-[#C8362D]">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={() => void fetchMetrics()}>
            Retry
          </Button>
        </div>
      )}

      {/* 4 Primary Metric Tiles */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-[var(--border)] border-t-4 border-t-[#0B5563] bg-[var(--card)] p-4">
          <div className="text-xs font-medium text-[var(--muted-foreground)]">Contacted</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#17252A]">
            {metrics.contacted}
          </div>
          <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
            Conversations with outbound opener
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] border-t-4 border-t-[#0B5563] bg-[var(--card)] p-4">
          <div className="text-xs font-medium text-[var(--muted-foreground)]">
            Resolved (TMS Verified)
          </div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#0B5563]">
            {metrics.resolved}
          </div>
          <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
            Rescued {metrics.rescued} · RTO {metrics.rtoConfirmed}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] border-t-4 border-t-[#F5B301] bg-[var(--card)] p-4">
          <div className="text-xs font-medium text-[var(--muted-foreground)]">Rescued %</div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#0B5563]">
            {metrics.rescuedPct === null ? "No data yet" : `${metrics.rescuedPct}%`}
          </div>
          <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
            (reattempt + address + prepaid) / contacted
          </div>
        </div>

        <div className="rounded-lg border border-[var(--border)] border-t-4 border-t-[#D2E0E0] bg-[var(--card)] p-4">
          <div className="text-xs font-medium text-[var(--muted-foreground)]">
            Median Resolve Time
          </div>
          <div className="mt-1 font-mono text-2xl font-semibold text-[#17252A]">
            {formatDuration(metrics.medianResolveSec)}
          </div>
          <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
            resolved_at − first_outbound_at
          </div>
        </div>
      </div>

      {/* Secondary Tiles: RTO, Escalated, Unknown writes, Cost per rescue */}
      <div className="grid grid-cols-2 divide-x divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--card)] lg:grid-cols-4 lg:divide-y-0">
        <div className="p-3.5">
          <div className="text-xs text-[var(--muted-foreground)]">RTO Confirmed</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#17252A]">
            {metrics.rtoConfirmed}
          </div>
        </div>
        <div className="p-3.5">
          <div className="text-xs text-[var(--muted-foreground)]">Escalated</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#C8362D]">
            {metrics.escalated}
          </div>
        </div>
        <div className="p-3.5">
          <div className="text-xs text-[var(--muted-foreground)]">Unknown Writes</div>
          <div
            className={`mt-1 font-mono text-lg font-semibold ${
              metrics.unknownWrites > 0 ? "text-[#C8362D]" : "text-[#17252A]"
            }`}
          >
            {metrics.unknownWrites}
          </div>
        </div>
        <div className="p-3.5">
          <div className="text-xs text-[var(--muted-foreground)]">₹ per Rescue (LLM)</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#17252A]">
            {metrics.llm.costPerRescueInr === null
              ? "No data yet"
              : `₹${metrics.llm.costPerRescueInr}`}
          </div>
          <div className="font-mono text-[10px] text-[var(--muted-foreground)]">
            {metrics.llm.calls} calls · ₹{metrics.llm.totalCostInr} total
          </div>
        </div>
      </div>

      {metrics.contacted === 0 && (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-6 text-center">
          <p className="text-sm text-[var(--muted-foreground)]">
            No outreach yet. Start from the queue or create a test NDR.
          </p>
          <Button asChild size="sm" className="mt-3">
            <Link href="/queue">Go to Queue</Link>
          </Button>
        </div>
      )}

      {/* Funnel */}
      <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
        <h2 className="text-sm font-semibold">Funnel</h2>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
          {funnelStages.map((s) => (
            <div key={s.label} className="rounded border border-[var(--border)] bg-[var(--background)] p-3">
              <div className="text-xs text-[var(--muted-foreground)]">{s.label}</div>
              <div className="mt-1 font-mono text-lg font-semibold">{s.val}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Outcomes by Reason */}
        <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
          <h2 className="text-sm font-semibold">Outcomes by Reason</h2>
          {metrics.byReason.length === 0 ? (
            <p className="mt-2 text-xs text-[var(--muted-foreground)]">No NDR rows yet.</p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                  <tr>
                    <th className="py-2 pr-2">Reason</th>
                    <th className="px-2 py-2">NDRs</th>
                    <th className="px-2 py-2">Contacted</th>
                    <th className="px-2 py-2">Rescued</th>
                    <th className="px-2 py-2">RTO</th>
                    <th className="pl-2 py-2">Escalated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] font-mono">
                  {metrics.byReason.map((r) => (
                    <tr key={r.reasonCode}>
                      <td className="py-2 pr-2 font-sans font-medium">{r.reasonCode}</td>
                      <td className="px-2 py-2">{r.total}</td>
                      <td className="px-2 py-2">{r.contacted}</td>
                      <td className="px-2 py-2 font-semibold text-[#0B5563]">{r.rescued}</td>
                      <td className="px-2 py-2">{r.rto}</td>
                      <td className="pl-2 py-2 font-semibold text-[#C8362D]">{r.escalated}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Writes Needing Attention & Sync Health */}
        <div className="space-y-4">
          <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <h2 className="text-sm font-semibold">Writes Needing Attention</h2>
            {metrics.writesNeedingAttention.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--muted-foreground)]">
                Zero unknown or failed TMS writes.
              </p>
            ) : (
              <ul className="mt-2.5 space-y-2 text-xs">
                {metrics.writesNeedingAttention.map((w) => (
                  <li
                    key={w.id}
                    className="flex items-center justify-between gap-2 rounded border border-[var(--border)] bg-[var(--background)] p-2"
                  >
                    <div>
                      <Link
                        href={`/shipments/${w.shipmentId}`}
                        className="font-mono font-semibold underline"
                      >
                        {w.awb}
                      </Link>{" "}
                      · {w.opType} ({w.status}, {w.attempts} attempts)
                      {w.lastError && (
                        <div className="font-mono text-[11px] text-[#C8362D]">{w.lastError}</div>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <h2 className="text-sm font-semibold">Sync Health</h2>
            <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
              <div>
                <dt className="text-[var(--muted-foreground)]">Next page cursor</dt>
                <dd className="font-mono font-semibold">{metrics.syncHealth.nextPage}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">Status</dt>
                <dd className="font-mono">{metrics.syncHealth.running ? "running" : "idle"}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">Last full cycle</dt>
                <dd className="font-mono">{metrics.syncHealth.lastCompletedAt ?? "Backfill in progress"}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">Last error</dt>
                <dd className="font-mono">{metrics.syncHealth.lastError ?? "None"}</dd>
              </div>
            </dl>
          </section>
        </div>
      </div>
    </div>
  );
}
