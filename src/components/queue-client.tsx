"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, ExternalLink, Plus, RefreshCw, Search, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useVisibilityPoll } from "./use-visibility-poll";

export interface QueueItem {
  id: string;
  awb: string;
  ndrId: string;
  brand: string;
  customerName: string | null;
  phoneMasked: string | null;
  city: string | null;
  pincode: string | null;
  codAmount: number | null;
  paymentMode: string | null;
  tmsStatus: string | null;
  reasonCode: string;
  language: string;
  state: string;
  mode: string | null;
  outcome: string | null;
  escalationReason: string | null;
  conversationId: string | null;
  chatUrl: string | null;
  attemptedAt: string | null;
  firstOutboundAt: string | null;
  resolvedAt: string | null;
  source: string | null;
}

interface SyncStatus {
  nextPage: number;
  lastCompletedAt: string | null;
  lastError: string | null;
}

const STATE_BADGE_CLASSES: Record<string, string> = {
  RESOLVED: "bg-[#0B5563]/10 text-[#0B5563] border-[#0B5563]/30",
  ESCALATED: "bg-[#C8362D]/12 text-[#C8362D] border-[#C8362D]/35",
  HUMAN: "bg-[#F5B301]/25 text-[#17252A] border-[#F5B301]/65",
  CONFIRMING: "bg-[#F5B301]/15 text-[#17252A] border-[#F5B301]/45",
  OPTED_OUT: "bg-[#E6EFEF] text-[#465B61] border-[#C3D5D5]",
  CLOSED: "bg-[#E6EFEF] text-[#465B61] border-[#C3D5D5]",
};

function formatAge(iso: string | null): string {
  if (!iso) return "—";
  const diffMin = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000));
  if (diffMin < 60) return `${diffMin}m`;
  const h = Math.floor(diffMin / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function QueueClient({
  brands,
  cities,
}: {
  brands: string[];
  cities: string[];
}) {
  const [tab, setTab] = useState<"needs_you" | "all">("all");
  const [q, setQ] = useState("");
  const [stateFilter, setStateFilter] = useState("");
  const [reasonFilter, setReasonFilter] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [cityFilter, setCityFilter] = useState("");
  const [langFilter, setLangFilter] = useState("");

  const [items, setItems] = useState<QueueItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    text: string;
    shipmentId?: string;
    chatUrl?: string;
  } | null>(null);

  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Create test NDR modal
  const [showDemoModal, setShowDemoModal] = useState(false);
  const [demoReason, setDemoReason] = useState("CUSTOMER_NOT_REACHABLE");
  const [demoLang, setDemoLang] = useState("hinglish");
  const [demoName, setDemoName] = useState("Aarav Demo");
  const [demoSimDrop, setDemoSimDrop] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const buildQueryString = useCallback(
    (cursor?: string) => {
      const sp = new URLSearchParams();
      if (tab === "needs_you") sp.set("needsHuman", "true");
      if (q.trim()) sp.set("q", q.trim());
      if (stateFilter) sp.set("state", stateFilter);
      if (reasonFilter) sp.set("reason", reasonFilter);
      if (brandFilter) sp.set("brand", brandFilter);
      if (cityFilter) sp.set("city", cityFilter);
      if (langFilter) sp.set("lang", langFilter);
      if (cursor) sp.set("cursor", cursor);
      sp.set("limit", "25");
      return sp.toString();
    },
    [tab, q, stateFilter, reasonFilter, brandFilter, cityFilter, langFilter],
  );

  const fetchQueue = useCallback(
    async (appendCursor?: string) => {
      try {
        const qs = buildQueryString(appendCursor);
        const resp = await fetch(`/api/shipments?${qs}`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as { items: QueueItem[]; nextCursor: string | null };
        setItems((prev) => (appendCursor ? [...prev, ...data.items] : data.items));
        setNextCursor(data.nextCursor);
        setStaleError(null);
      } catch {
        setStaleError("Reconnecting — showing cached rows.");
      } finally {
        setLoading(false);
      }
    },
    [buildQueryString],
  );

  const fetchSyncStatus = useCallback(async () => {
    try {
      const resp = await fetch("/api/sync/status", { cache: "no-store" });
      if (resp.ok) {
        setSyncStatus((await resp.json()) as SyncStatus);
      }
    } catch {
      // keep stale status
    }
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const qs = buildQueryString();
        const resp = await fetch(`/api/shipments?${qs}`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as { items: QueueItem[]; nextCursor: string | null };
        if (active) {
          setItems(data.items);
          setNextCursor(data.nextCursor);
          setStaleError(null);
        }
      } catch {
        if (active) setStaleError("Reconnecting — showing cached rows.");
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [buildQueryString]);

  useEffect(() => {
    let active = true;
    const loadStatus = async () => {
      try {
        const resp = await fetch("/api/sync/status", { cache: "no-store" });
        if (resp.ok && active) {
          setSyncStatus((await resp.json()) as SyncStatus);
        }
      } catch {
        // keep stale status
      }
    };
    void loadStatus();
    return () => {
      active = false;
    };
  }, []);

  useVisibilityPoll(() => {
    void fetchQueue();
    void fetchSyncStatus();
  }, 5000);

  function clearFilters() {
    setQ("");
    setStateFilter("");
    setReasonFilter("");
    setBrandFilter("");
    setCityFilter("");
    setLangFilter("");
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 25) return prev;
      return [...prev, id];
    });
  }

  async function handleStartSingleOutreach(shipmentId: string) {
    setBusyAction(shipmentId);
    try {
      const resp = await fetch(`/api/shipments/${shipmentId}/outreach`, { method: "POST" });
      const data = (await resp.json()) as {
        conversationId?: string;
        chatUrl?: string;
        error?: { message?: string };
      };
      if (!resp.ok) {
        setBanner({ text: data.error?.message || "Could not start outreach" });
        return;
      }
      setBanner({
        text: "Outreach started.",
        shipmentId,
        chatUrl: data.chatUrl,
      });
      await fetchQueue();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleBatchOutreach() {
    if (selectedIds.length === 0) return;
    setBusyAction("batch");
    try {
      const resp = await fetch("/api/outreach/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: selectedIds }),
      });
      const data = (await resp.json()) as { started?: number; skipped?: number; error?: { message?: string } };
      if (!resp.ok) {
        setBanner({ text: data.error?.message || "Batch outreach failed" });
        return;
      }
      setBanner({ text: `Batch outreach: ${data.started ?? 0} started, ${data.skipped ?? 0} skipped.` });
      setSelectedIds([]);
      await fetchQueue();
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSyncNow() {
    setSyncing(true);
    try {
      const resp = await fetch("/api/sync", { method: "POST" });
      const data = (await resp.json()) as SyncStatus & { status?: string; error?: { message?: string } };
      if (!resp.ok) {
        setBanner({ text: data.error?.message || "TMS sync failed" });
        return;
      }
      setSyncStatus({
        nextPage: data.nextPage ?? 1,
        lastCompletedAt: data.lastCompletedAt ?? null,
        lastError: data.lastError ?? null,
      });
      setBanner({ text: `TMS sync ${data.status ?? "ok"} (next page ${data.nextPage ?? 1}).` });
      await fetchQueue();
    } finally {
      setSyncing(false);
    }
  }

  async function handleCreateDemoNdr(e: FormEvent) {
    e.preventDefault();
    setDemoError(null);
    setCreatingDemo(true);
    try {
      const resp = await fetch("/api/demo/ndr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason_code: demoReason,
          language: demoLang,
          customer_name: demoName,
          simulate_lost_response: demoSimDrop,
        }),
      });
      const data = (await resp.json()) as {
        awb?: string;
        shipmentId?: string;
        chatUrl?: string;
        error?: { message?: string };
      };
      if (!resp.ok) {
        setDemoError(data.error?.message || "Failed to create test NDR");
        return;
      }
      setShowDemoModal(false);
      setBanner({
        text: `Created test NDR ${data.awb}${demoSimDrop ? " (Simulate lost response armed)" : ""}.`,
        shipmentId: data.shipmentId,
        chatUrl: data.chatUrl,
      });
      await fetchQueue();
    } catch {
      setDemoError("Network error creating test NDR");
    } finally {
      setCreatingDemo(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--foreground)]">Shipment Queue</h1>
          <p className="text-xs text-[var(--muted-foreground)]">
            Server-side filtered NDR queue · Polls every 5 s while visible
            {syncStatus
              ? ` · Sync page ${syncStatus.nextPage}${syncStatus.lastError ? ` (${syncStatus.lastError})` : ""}`
              : ""}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleBatchOutreach}
              disabled={busyAction === "batch"}
            >
              <Send className="mr-1.5 h-3.5 w-3.5" />
              Start outreach ({selectedIds.length})
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" onClick={handleSyncNow} disabled={syncing}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
            {syncing ? "Syncing..." : "Sync TMS"}
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => {
              setDemoError(null);
              setShowDemoModal(true);
            }}
          >
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            Create test NDR
          </Button>
        </div>
      </div>

      {/* Tabs: Needs you first, then All shipments */}
      <div className="flex items-center gap-2 border-b border-[var(--border)]">
        <button
          type="button"
          onClick={() => setTab("needs_you")}
          className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            tab === "needs_you"
              ? "border-[#0B5563] font-semibold text-[#0B5563]"
              : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          }`}
        >
          Needs you
        </button>
        <button
          type="button"
          onClick={() => setTab("all")}
          className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            tab === "all"
              ? "border-[#0B5563] font-semibold text-[#0B5563]"
              : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          }`}
        >
          All shipments
        </button>
      </div>

      {/* Filter Bar */}
      <div className="grid grid-cols-1 gap-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-3 sm:grid-cols-2 lg:grid-cols-7">
        <div className="relative lg:col-span-2">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-[var(--muted-foreground)]" />
          <input
            type="search"
            aria-label="Search AWB or NDR"
            placeholder="Search AWB or NDR id..."
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="w-full rounded-md border border-[var(--input)] bg-white py-1.5 pr-3 pl-8 text-sm focus:border-[#0B5563] focus:outline-none"
          />
        </div>

        <select
          aria-label="Filter state"
          value={stateFilter}
          onChange={(e) => setStateFilter(e.target.value)}
          className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-sm"
        >
          <option value="">All states</option>
          <option value="UNCONTACTED">UNCONTACTED</option>
          <option value="AWAITING_REPLY">AWAITING_REPLY</option>
          <option value="COLLECTING">COLLECTING</option>
          <option value="CONFIRMING">CONFIRMING</option>
          <option value="EXECUTING">EXECUTING</option>
          <option value="RESOLVED">RESOLVED</option>
          <option value="ESCALATED">ESCALATED</option>
          <option value="HUMAN">HUMAN</option>
          <option value="OPTED_OUT">OPTED_OUT</option>
          <option value="CLOSED">CLOSED</option>
        </select>

        <select
          aria-label="Filter reason"
          value={reasonFilter}
          onChange={(e) => setReasonFilter(e.target.value)}
          className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-sm"
        >
          <option value="">All reasons</option>
          <option value="CUSTOMER_NOT_REACHABLE">CUSTOMER_NOT_REACHABLE</option>
          <option value="ADDRESS_ISSUE">ADDRESS_ISSUE</option>
          <option value="FUTURE_DELIVERY_REQUESTED">FUTURE_DELIVERY_REQUESTED</option>
          <option value="CUSTOMER_REFUSED">CUSTOMER_REFUSED</option>
          <option value="COD_NOT_READY">COD_NOT_READY</option>
        </select>

        <select
          aria-label="Filter brand"
          value={brandFilter}
          onChange={(e) => setBrandFilter(e.target.value)}
          className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-sm"
        >
          <option value="">All brands</option>
          {brands.map((b) => (
            <option key={b} value={b}>
              {b}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter city"
          value={cityFilter}
          onChange={(e) => setCityFilter(e.target.value)}
          className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-sm"
        >
          <option value="">All cities</option>
          {cities.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter language"
          value={langFilter}
          onChange={(e) => setLangFilter(e.target.value)}
          className="rounded-md border border-[var(--input)] bg-white px-2.5 py-1.5 text-sm"
        >
          <option value="">All languages</option>
          <option value="en">English (en)</option>
          <option value="hinglish">Hinglish</option>
          <option value="hi">Hindi (hi)</option>
          <option value="ta">Tamil (ta)</option>
        </select>
      </div>

      {staleError && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-md border border-[#C8362D]/40 bg-[#C8362D]/10 px-3 py-2 text-xs font-medium text-[#C8362D]"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{staleError}</span>
        </div>
      )}

      {banner && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#0B5563]/30 bg-[#0B5563]/8 px-3 py-2 text-xs text-[#17252A]">
          <span className="font-medium">{banner.text}</span>
          <div className="flex items-center gap-3">
            {banner.shipmentId && (
              <Link
                href={`/shipments/${banner.shipmentId}`}
                className="font-semibold text-[#0B5563] underline"
              >
                Open shipment
              </Link>
            )}
            {banner.chatUrl && (
              <a
                href={banner.chatUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-[#0B5563] underline"
              >
                Open customer chat <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        </div>
      )}

      {/* Loading Skeletons */}
      {loading ? (
        <div className="space-y-2 rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
          {[1, 2, 3, 4, 5].map((n) => (
            <div key={n} className="h-10 animate-pulse rounded bg-[var(--muted)]" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-8 text-center">
          <p className="text-sm text-[var(--muted-foreground)]">No shipments match.</p>
          <Button type="button" variant="outline" size="sm" className="mt-3" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      ) : (
        <>
          {/* Desktop Table (>=900px) */}
          <div className="hidden overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--card)] min-[900px]:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--border)] bg-[var(--muted)] text-xs font-semibold text-[var(--muted-foreground)]">
                <tr>
                  <th className="w-10 px-3 py-2.5">Sel</th>
                  <th className="px-3 py-2.5">AWB</th>
                  <th className="px-3 py-2.5">Brand</th>
                  <th className="px-3 py-2.5">Reason</th>
                  <th className="px-3 py-2.5">Lang</th>
                  <th className="px-3 py-2.5">State</th>
                  <th className="px-3 py-2.5">Age</th>
                  <th className="px-3 py-2.5">COD</th>
                  <th className="px-3 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {items.map((item) => {
                  const badgeCls =
                    STATE_BADGE_CLASSES[item.state] ??
                    "bg-[#0B5563]/8 text-[#0B5563] border-[#0B5563]/20";
                  return (
                    <tr key={item.id} className="hover:bg-[var(--background)]">
                      <td className="px-3 py-2.5">
                        <input
                          type="checkbox"
                          aria-label={`Select ${item.awb}`}
                          checked={selectedIds.includes(item.id)}
                          onChange={() => toggleSelect(item.id)}
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <Link
                          href={`/shipments/${item.id}`}
                          className="font-mono text-xs font-semibold text-[#0B5563] hover:underline"
                        >
                          {item.awb}
                        </Link>
                        {item.city && (
                          <div className="text-[11px] text-[var(--muted-foreground)]">
                            {item.city} {item.pincode ?? ""}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs font-medium">{item.brand}</td>
                      <td className="px-3 py-2.5 text-xs">{item.reasonCode}</td>
                      <td className="px-3 py-2.5 font-mono text-xs">{item.language}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`inline-block rounded border px-2 py-0.5 text-[11px] font-medium ${badgeCls}`}
                        >
                          {item.state}
                        </span>
                        {item.mode === "human" && (
                          <span className="ml-1 inline-block rounded bg-[#F5B301] px-1.5 py-0.5 text-[10px] font-semibold text-[#17252A]">
                            Human
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs text-[var(--muted-foreground)]">
                        {formatAge(item.attemptedAt)}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-xs">
                        {item.codAmount !== null ? `₹${item.codAmount}` : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="flex justify-end gap-2">
                          <Button asChild size="sm" variant="outline">
                            <Link href={`/shipments/${item.id}`}>Open</Link>
                          </Button>
                          {item.state === "UNCONTACTED" ? (
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => handleStartSingleOutreach(item.id)}
                              disabled={busyAction === item.id}
                            >
                              {busyAction === item.id ? "Starting..." : "Start outreach"}
                            </Button>
                          ) : item.chatUrl ? (
                            <Button asChild size="sm" variant="secondary">
                              <a href={item.chatUrl} target="_blank" rel="noreferrer">
                                Chat
                              </a>
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Cards (<900px) */}
          <div className="space-y-2 min-[900px]:hidden">
            {items.map((item) => {
              const badgeCls =
                STATE_BADGE_CLASSES[item.state] ??
                "bg-[#0B5563]/8 text-[#0B5563] border-[#0B5563]/20";
              return (
                <div
                  key={item.id}
                  className="rounded-md border border-[var(--border)] bg-[var(--card)] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <Link
                        href={`/shipments/${item.id}`}
                        className="font-mono text-xs font-semibold text-[#0B5563] underline"
                      >
                        {item.awb}
                      </Link>
                      <div className="text-xs text-[var(--muted-foreground)]">
                        {item.brand} · {item.reasonCode} · {item.language}
                      </div>
                    </div>
                    <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${badgeCls}`}>
                      {item.state}
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-xs">
                    <span className="font-mono text-[var(--muted-foreground)]">
                      ₹{item.codAmount ?? 0} · {formatAge(item.attemptedAt)}
                    </span>
                    <div className="flex gap-2">
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/shipments/${item.id}`}>Open</Link>
                      </Button>
                      {item.chatUrl && (
                        <Button asChild size="sm" variant="secondary">
                          <a href={item.chatUrl} target="_blank" rel="noreferrer">
                            Chat
                          </a>
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {nextCursor && (
            <div className="flex justify-center pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void fetchQueue(nextCursor)}
              >
                Load more
              </Button>
            </div>
          )}
        </>
      )}

      {/* Create Test NDR Modal */}
      {showDemoModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="demo-ndr-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="w-full max-w-md rounded-lg border border-[var(--border)] border-t-4 border-t-[#0B5563] bg-[var(--card)] p-5">
            <h2 id="demo-ndr-title" className="text-base font-semibold text-[var(--foreground)]">
              Create Test NDR
            </h2>
            <p className="mt-1 text-xs text-[var(--muted-foreground)]">
              Calls TMS <span className="font-mono">POST /v1/sandbox/ndr</span> and opens outreach.
            </p>

            <form onSubmit={handleCreateDemoNdr} className="mt-4 space-y-3">
              <div>
                <label htmlFor="demo-reason" className="block text-xs font-medium">
                  Failure reason
                </label>
                <select
                  id="demo-reason"
                  value={demoReason}
                  onChange={(e) => setDemoReason(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[var(--input)] bg-white px-3 py-2 text-sm"
                >
                  <option value="CUSTOMER_NOT_REACHABLE">CUSTOMER_NOT_REACHABLE</option>
                  <option value="ADDRESS_ISSUE">ADDRESS_ISSUE</option>
                  <option value="FUTURE_DELIVERY_REQUESTED">FUTURE_DELIVERY_REQUESTED</option>
                  <option value="CUSTOMER_REFUSED">CUSTOMER_REFUSED</option>
                  <option value="COD_NOT_READY">COD_NOT_READY</option>
                </select>
              </div>

              <div>
                <label htmlFor="demo-language" className="block text-xs font-medium">
                  Language
                </label>
                <select
                  id="demo-language"
                  value={demoLang}
                  onChange={(e) => setDemoLang(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[var(--input)] bg-white px-3 py-2 text-sm"
                >
                  <option value="hinglish">Hinglish (hinglish)</option>
                  <option value="en">English (en)</option>
                  <option value="hi">Hindi (hi)</option>
                  <option value="ta">Tamil (ta)</option>
                </select>
              </div>

              <div>
                <label htmlFor="demo-name" className="block text-xs font-medium">
                  Customer name
                </label>
                <input
                  id="demo-name"
                  type="text"
                  required
                  value={demoName}
                  onChange={(e) => setDemoName(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[var(--input)] bg-white px-3 py-2 text-sm"
                />
              </div>

              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-[var(--border)] bg-[var(--background)] p-2.5 text-xs">
                <input
                  id="simulate-lost-response"
                  type="checkbox"
                  checked={demoSimDrop}
                  onChange={(e) => setDemoSimDrop(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  <strong className="block font-medium text-[var(--foreground)]">
                    Simulate lost response
                  </strong>
                  <span className="text-[var(--muted-foreground)]">
                    Discards the first successful TMS write response for this conversation only and
                    verifies via GET.
                  </span>
                </span>
              </label>

              {demoError && (
                <div className="rounded bg-[#C8362D]/10 px-3 py-2 text-xs text-[#C8362D]">
                  {demoError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setShowDemoModal(false)}
                  disabled={creatingDemo}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={creatingDemo}>
                  {creatingDemo ? "Creating..." : "Create & start chat"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
