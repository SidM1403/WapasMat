"use client";

import Link from "next/link";
import { useCallback, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Copy,
  ExternalLink,
  Package,
  RefreshCw,
  Send,
  ShieldAlert,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FIXED_RTO_REASONS } from "@/engine/validate";
import { useVisibilityPoll } from "./use-visibility-poll";

interface AttemptEntry {
  attempt: number;
  at: string;
  httpStatus: number;
  outcome: string;
  code?: string;
  replay?: boolean;
}

export interface ShipmentDetailData {
  shipment: {
    id: string;
    tenantId: string;
    awb: string;
    brand: string;
    customerName: string | null;
    phoneMasked: string | null;
    preferredLanguage: string | null;
    line1: string | null;
    landmark: string | null;
    city: string | null;
    pincode: string | null;
    paymentMode: string | null;
    codAmount: number | null;
    items: unknown;
    tmsStatus: string | null;
    syncedAt: string | null;
  };
  ndr: {
    id: string;
    ndrId: string;
    reasonCode: string;
    courierRemark: string | null;
    attemptNo: number | null;
    attemptedAt: string | null;
    status: string;
    source: string | null;
  } | null;
  conversation: {
    id: string;
    channel: string;
    state: string;
    mode: string;
    language: string;
    version: number;
    outcome: string | null;
    escalationReason: string | null;
    pendingAction: unknown;
    firstOutboundAt: string | null;
    lastInboundAt: string | null;
    firstReplyAt: string | null;
    resolvedAt: string | null;
    chatUrl: string | null;
    messages: Array<{
      id: string;
      direction: string;
      sender: string;
      body: string;
      templateKey: string | null;
      createdAt: string | null;
    }>;
  } | null;
  operations: Array<{
    id: string;
    opType: string;
    opClass: string;
    payload: unknown;
    idempotencyKey: string;
    status: string;
    attempts: number;
    attemptLog: unknown;
    lastError: string | null;
    requestedBy: string;
    verifiedAt: string | null;
    createdAt: string | null;
  }>;
  timeline: Array<{
    id: number;
    type: string;
    actor: string;
    summary: string;
    data: unknown;
    createdAt: string | null;
  }>;
  liveTmsError: string | null;
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("en-IN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function nextDefaultDateIso(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 330 * 60_000);
  const d1 = new Date(ist.getTime() + 86_400_000);
  const target = d1.getUTCDay() === 0 ? new Date(ist.getTime() + 2 * 86_400_000) : d1;
  return target.toISOString().slice(0, 10);
}

export function ShipmentDetailClient({ initial }: { initial: ShipmentDetailData }) {
  const [data, setData] = useState<ShipmentDetailData>(initial);
  const [mobileTab, setMobileTab] = useState<"conversation" | "proof">("conversation");
  const [refreshing, setRefreshing] = useState(false);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [versionConflict, setVersionConflict] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Agent composer
  const [agentMsg, setAgentMsg] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);

  // Agent validated action form + explicit confirm step
  const [actionType, setActionType] = useState<"reattempt" | "address" | "payment_mode" | "rto">("reattempt");
  const [reattemptDate, setReattemptDate] = useState(nextDefaultDateIso);
  const [reattemptSlot, setReattemptSlot] = useState<"morning" | "afternoon" | "evening">("morning");
  const [reattemptNote, setReattemptNote] = useState("");
  const [addrLine1, setAddrLine1] = useState(initial.shipment.line1 ?? "");
  const [addrLandmark, setAddrLandmark] = useState(initial.shipment.landmark ?? "");
  const [addrCity, setAddrCity] = useState(initial.shipment.city ?? "");
  const [addrPincode, setAddrPincode] = useState(initial.shipment.pincode ?? "");
  const [rtoReason, setRtoReason] = useState<string>(
    initial.ndr?.reasonCode === "CUSTOMER_REFUSED"
      ? "Customer refused delivery"
      : "Customer requested return",
  );
  const [confirmPending, setConfirmPending] = useState(false);

  // Close form
  const [showCloseInput, setShowCloseInput] = useState(false);
  const [closeReason, setCloseReason] = useState("Resolved manually with customer");

  const reloadDetail = useCallback(
    async (withTmsRefresh = false) => {
      try {
        const qs = withTmsRefresh ? "?refresh=true" : "";
        const resp = await fetch(`/api/shipments/${initial.shipment.id}${qs}`, { cache: "no-store" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const next = (await resp.json()) as ShipmentDetailData;
        setData(next);
        setStaleError(null);
        setVersionConflict(false);
      } catch {
        setStaleError("Could not refresh detail — showing cached snapshot.");
      }
    },
    [initial.shipment.id],
  );

  useVisibilityPoll(() => {
    void reloadDetail(false);
  }, 5000);

  async function handleManualRefresh() {
    setRefreshing(true);
    await reloadDetail(true);
    setRefreshing(false);
  }

  async function handleCopyChatLink() {
    if (!data.conversation?.chatUrl) return;
    const fullUrl = `${window.location.origin}${data.conversation.chatUrl}`;
    await navigator.clipboard.writeText(fullUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 2000);
  }

  async function handleStartOutreach() {
    setActionBusy(true);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/shipments/${data.shipment.id}/outreach`, { method: "POST" });
      if (!resp.ok) {
        const body = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
        setFeedback({ kind: "err", text: body?.error?.message || "Failed to start outreach" });
        return;
      }
      setFeedback({ kind: "ok", text: "Outreach started and customer chat link created." });
      await reloadDetail(false);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleTakeoverOrRelease(kind: "takeover" | "release") {
    if (!data.conversation) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/conversations/${data.conversation.id}/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version: data.conversation.version }),
      });
      const body = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (resp.status === 409) {
        setVersionConflict(true);
        setFeedback({ kind: "err", text: body?.error?.message || "Conversation changed, reload." });
        return;
      }
      if (!resp.ok) {
        setFeedback({ kind: "err", text: body?.error?.message || `Failed to ${kind}` });
        return;
      }
      setFeedback({
        kind: "ok",
        text: kind === "takeover" ? "Took over conversation (AI paused)." : "Released conversation back to AI.",
      });
      await reloadDetail(false);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSendAgentMessage(e: FormEvent) {
    e.preventDefault();
    if (!data.conversation || !agentMsg.trim()) return;
    setSendingMsg(true);
    setFeedback(null);
    try {
      const clientMsgId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `agent-${Date.now()}`;
      const resp = await fetch(`/api/conversations/${data.conversation.id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: agentMsg.trim(), clientMsgId }),
      });
      const body = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (!resp.ok) {
        setFeedback({ kind: "err", text: body?.error?.message || "Failed to send message" });
        return;
      }
      setAgentMsg("");
      await reloadDetail(false);
    } finally {
      setSendingMsg(false);
    }
  }

  function currentActionParams(): Record<string, unknown> {
    if (actionType === "reattempt") {
      return { date: reattemptDate, slot: reattemptSlot, note: reattemptNote };
    }
    if (actionType === "address") {
      return {
        line1: addrLine1,
        ...(addrLandmark.trim() ? { landmark: addrLandmark.trim() } : {}),
        city: addrCity,
        pincode: addrPincode,
      };
    }
    if (actionType === "payment_mode") {
      return { mode: "prepaid" };
    }
    return { reason: rtoReason };
  }

  async function handleExecuteAgentAction() {
    if (!data.conversation) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/conversations/${data.conversation.id}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: actionType,
          params: currentActionParams(),
          version: data.conversation.version,
        }),
      });
      const body = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (resp.status === 409) {
        setVersionConflict(true);
        setConfirmPending(false);
        setFeedback({ kind: "err", text: body?.error?.message || "Conversation changed, reload." });
        return;
      }
      if (!resp.ok) {
        setFeedback({ kind: "err", text: body?.error?.message || "Action failed validation or TMS write" });
        return;
      }
      setConfirmPending(false);
      setFeedback({ kind: "ok", text: `Verified ${actionType} action written to TMS.` });
      await reloadDetail(true);
    } finally {
      setActionBusy(false);
    }
  }

  async function handleCloseConversation(e: FormEvent) {
    e.preventDefault();
    if (!data.conversation) return;
    setActionBusy(true);
    setFeedback(null);
    try {
      const resp = await fetch(`/api/conversations/${data.conversation.id}/close`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: closeReason.trim() || "Closed by agent",
          version: data.conversation.version,
        }),
      });
      const body = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
      if (resp.status === 409) {
        setVersionConflict(true);
        setFeedback({ kind: "err", text: body?.error?.message || "Conversation changed, reload." });
        return;
      }
      if (!resp.ok) {
        setFeedback({ kind: "err", text: body?.error?.message || "Failed to close conversation" });
        return;
      }
      setShowCloseInput(false);
      setFeedback({ kind: "ok", text: "Conversation closed." });
      await reloadDetail(false);
    } finally {
      setActionBusy(false);
    }
  }

  const conv = data.conversation;
  const primaryOp = data.operations[0] ?? null;
  const verifiedOp = data.operations.find((op) => op.status === "succeeded") ?? null;
  const firstAttemptAt =
    primaryOp && Array.isArray(primaryOp.attemptLog) && primaryOp.attemptLog.length > 0
      ? (primaryOp.attemptLog[0] as AttemptEntry).at
      : primaryOp?.createdAt ?? null;

  const knockSteps = [
    { label: "Failed", at: data.ndr?.attemptedAt ?? null },
    { label: "Contacted", at: conv?.firstOutboundAt ?? null },
    { label: "Replied", at: conv?.firstReplyAt ?? null },
    { label: "Confirmed", at: primaryOp?.createdAt ?? null },
    { label: "Written", at: firstAttemptAt },
    { label: "Verified", at: verifiedOp?.verifiedAt ?? null },
  ];

  const isHumanMode = conv?.mode === "human";
  const isOptedOut = conv?.state === "OPTED_OUT";
  const isClosed = conv?.state === "CLOSED";

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button asChild variant="outline" size="sm">
            <Link href="/queue">
              <ArrowLeft className="mr-1 h-4 w-4" />
              Queue
            </Link>
          </Button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-mono text-lg font-semibold text-[var(--foreground)]">
                {data.shipment.awb}
              </h1>
              <span className="rounded border border-[var(--border)] bg-white px-2 py-0.5 text-xs font-medium">
                {data.shipment.brand}
              </span>
              {data.ndr && (
                <span className="rounded bg-[#0B5563]/10 px-2 py-0.5 text-xs font-medium text-[#0B5563]">
                  {data.ndr.reasonCode}
                </span>
              )}
            </div>
            <p className="text-xs text-[var(--muted-foreground)]">
              TMS Status: <span className="font-mono">{data.shipment.tmsStatus ?? "NDR"}</span> · Synced{" "}
              {fmtTime(data.shipment.syncedAt)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {conv?.chatUrl && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => void handleCopyChatLink()}>
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {copiedLink ? "Copied!" : "Copy chat link"}
              </Button>
              <Button asChild variant="secondary" size="sm">
                <a href={conv.chatUrl} target="_blank" rel="noreferrer">
                  Open chat <ExternalLink className="ml-1.5 h-3.5 w-3.5" />
                </a>
              </Button>
            </>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleManualRefresh()}
            disabled={refreshing}
          >
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            Refresh from TMS
          </Button>
        </div>
      </div>

      {/* Signature Knock Trail (Parcel Route) */}
      <section
        aria-label="Knock trail"
        className="rounded-lg border border-[var(--border)] bg-[var(--card)] p-4 sm:p-5"
      >
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-[#17252A]">
            <Package className="h-4 w-4 text-[#0B5563]" aria-hidden="true" />
            <span>Knock Trail</span>
          </div>
          <span className="text-xs text-[var(--muted-foreground)]">Parcel route</span>
        </div>

        {/* Desktop & Tablet Horizontal Parcel Route */}
        <ol className="hidden sm:flex sm:items-start">
          {knockSteps.map((step, index) => {
            const done = Boolean(step.at);
            const nextDone = index < knockSteps.length - 1 && Boolean(knockSteps[index + 1]?.at);
            return (
              <li key={step.label} className="flex min-w-0 flex-1 items-start last:flex-none">
                <div className="flex w-24 shrink-0 flex-col items-center text-center">
                  <span
                    className={`inline-flex h-7 w-7 items-center justify-center rounded-full border-2 ${
                      done
                        ? "border-[#0B5563] bg-[#0B5563] text-white"
                        : "border-[#C3D5D5] bg-[var(--background)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {done ? (
                      <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <span className="font-mono text-[11px] font-semibold">{index + 1}</span>
                    )}
                  </span>
                  <span className="mt-2 text-xs font-semibold text-[#17252A]">{step.label}</span>
                  <span className="mt-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                    {fmtTime(step.at)}
                  </span>
                </div>
                {index < knockSteps.length - 1 && (
                  <div
                    aria-hidden="true"
                    className={`mt-3.5 h-0 flex-1 border-t-2 border-dashed ${
                      done && nextDone
                        ? "border-[#0B5563]"
                        : done
                          ? "border-[#F5B301]"
                          : "border-[#C3D5D5]"
                    }`}
                  />
                )}
              </li>
            );
          })}
        </ol>

        {/* Mobile Vertical Parcel Route (<640px) */}
        <ol className="space-y-0 sm:hidden">
          {knockSteps.map((step, index) => {
            const done = Boolean(step.at);
            const isLast = index === knockSteps.length - 1;
            return (
              <li key={step.label} className="flex gap-3">
                <div className="flex flex-col items-center">
                  <span
                    className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
                      done
                        ? "border-[#0B5563] bg-[#0B5563] text-white"
                        : "border-[#C3D5D5] bg-[var(--background)] text-[var(--muted-foreground)]"
                    }`}
                  >
                    {done ? (
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <span className="font-mono text-[10px] font-semibold">{index + 1}</span>
                    )}
                  </span>
                  {!isLast && (
                    <div
                      aria-hidden="true"
                      className={`my-1 w-0 flex-1 border-l-2 border-dashed ${
                        done ? "border-[#0B5563]/60" : "border-[#C3D5D5]"
                      }`}
                    />
                  )}
                </div>
                <div className={`min-w-0 flex-1 ${isLast ? "pb-0" : "pb-3"}`}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold text-[#17252A]">{step.label}</span>
                    <span className="font-mono text-[11px] text-[var(--muted-foreground)]">
                      {fmtTime(step.at)}
                    </span>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </section>

      {(staleError || data.liveTmsError) && (
        <div className="flex items-center gap-2 rounded-md border border-[#C8362D]/40 bg-[#C8362D]/10 px-3 py-2 text-xs font-medium text-[#C8362D]">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{staleError || data.liveTmsError}</span>
        </div>
      )}

      {versionConflict && (
        <div className="flex items-center justify-between gap-2 rounded-md border border-[#C8362D] bg-[#C8362D]/10 px-3 py-2 text-xs font-medium text-[#C8362D]">
          <span>Conversation changed in another session or tab. Reload before retrying.</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void reloadDetail(false)}>
            Reload
          </Button>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`rounded-md border px-3 py-2 text-xs font-medium ${
            feedback.kind === "ok"
              ? "border-[#0B5563]/35 bg-[#0B5563]/10 text-[#0B5563]"
              : "border-[#C8362D]/40 bg-[#C8362D]/10 text-[#C8362D]"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Mobile Tabs (<900px) */}
      <div className="flex border-b border-[var(--border)] min-[900px]:hidden">
        <button
          type="button"
          onClick={() => setMobileTab("conversation")}
          className={`flex-1 border-b-2 py-2 text-xs font-semibold ${
            mobileTab === "conversation"
              ? "border-[#0B5563] text-[#0B5563]"
              : "border-transparent text-[var(--muted-foreground)]"
          }`}
        >
          Conversation & Takeover
        </button>
        <button
          type="button"
          onClick={() => setMobileTab("proof")}
          className={`flex-1 border-b-2 py-2 text-xs font-semibold ${
            mobileTab === "proof"
              ? "border-[#0B5563] text-[#0B5563]"
              : "border-transparent text-[var(--muted-foreground)]"
          }`}
        >
          Customer, Proof & Timeline
        </button>
      </div>

      {/* Main Split View */}
      <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-12">
        {/* Left: Conversation + Human Takeover */}
        <div
          className={`space-y-4 min-[900px]:col-span-7 ${
            mobileTab === "conversation" ? "block" : "hidden min-[900px]:block"
          }`}
        >
          <div className="rounded-lg border border-[var(--border)] bg-[var(--card)]">
            {isHumanMode && (
              <div className="flex items-center gap-2 rounded-t-lg border-b border-[#F5B301] bg-[#F5B301]/30 px-4 py-2.5 text-xs font-semibold text-[#17252A]">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>You are replying; AI is paused</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-3">
              <div>
                <h2 className="text-sm font-semibold">Conversation</h2>
                {conv && (
                  <p className="font-mono text-[11px] text-[var(--muted-foreground)]">
                    state={conv.state} · mode={conv.mode} · lang={conv.language} · v{conv.version}
                  </p>
                )}
              </div>

              {conv && !isClosed && !isOptedOut && (
                <div className="flex flex-wrap gap-2">
                  {!isHumanMode ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleTakeoverOrRelease("takeover")}
                      disabled={actionBusy}
                    >
                      Take over
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleTakeoverOrRelease("release")}
                      disabled={actionBusy}
                    >
                      Release to AI
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowCloseInput((v) => !v)}
                    disabled={actionBusy}
                  >
                    Close
                  </Button>
                </div>
              )}
            </div>

            {showCloseInput && conv && (
              <form
                onSubmit={handleCloseConversation}
                className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-4 py-2.5"
              >
                <input
                  type="text"
                  aria-label="Close reason"
                  value={closeReason}
                  onChange={(e) => setCloseReason(e.target.value)}
                  className="min-w-0 flex-1 rounded border border-[var(--input)] bg-white px-2.5 py-1 text-xs"
                />
                <Button type="submit" size="sm" disabled={actionBusy}>
                  Confirm close
                </Button>
              </form>
            )}

            {!conv ? (
              <div className="p-6 text-center">
                <p className="text-sm text-[var(--muted-foreground)]">Not contacted yet.</p>
                <Button
                  type="button"
                  size="sm"
                  className="mt-3"
                  onClick={() => void handleStartOutreach()}
                  disabled={actionBusy}
                >
                  Start outreach
                </Button>
              </div>
            ) : (
              <>
                <div className="max-h-96 space-y-2.5 overflow-y-auto bg-[var(--background)] p-4 font-sans">
                  {conv.messages.map((m) => {
                    const isCustomer = m.direction === "inbound";
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-col ${isCustomer ? "items-start" : "items-end"}`}
                      >
                        <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
                          <span className="font-semibold">{m.sender}</span>
                          {m.templateKey && <span className="font-mono">({m.templateKey})</span>}
                        </div>
                        <div
                          className={`max-w-[85%] break-words rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
                            isCustomer
                              ? "rounded-tl-sm border border-[var(--border)] bg-white text-[#17252A]"
                              : m.sender === "agent"
                                ? "rounded-tr-sm border border-[#F5B301]/60 bg-[#F5B301]/25 text-[#17252A]"
                                : "rounded-tr-sm bg-[#0B5563] text-white"
                          }`}
                        >
                          {m.body}
                        </div>
                        <span className="mt-0.5 font-mono text-[10px] text-[var(--muted-foreground)]">
                          {fmtTime(m.createdAt)}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Human Mode Composer & Validated Actions */}
                {isHumanMode && !isOptedOut && !isClosed && (
                  <div className="space-y-4 border-t border-[var(--border)] p-4">
                    <form onSubmit={handleSendAgentMessage} className="flex gap-2">
                      <input
                        type="text"
                        aria-label="Agent reply"
                        placeholder="Reply to customer (promise words blocked)..."
                        value={agentMsg}
                        onChange={(e) => setAgentMsg(e.target.value)}
                        className="min-w-0 flex-1 rounded-md border border-[var(--input)] bg-white px-3 py-2 text-sm"
                        disabled={sendingMsg}
                      />
                      <Button type="submit" size="sm" disabled={sendingMsg || !agentMsg.trim()}>
                        <Send className="mr-1.5 h-3.5 w-3.5" />
                        Send
                      </Button>
                    </form>

                    {/* Agent Validated Action Panel */}
                    <div className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--muted-foreground)]">
                          Validated TMS Action (via executor)
                        </span>
                        <select
                          aria-label="Agent action type"
                          value={actionType}
                          onChange={(e) => {
                            setActionType(e.target.value as typeof actionType);
                            setConfirmPending(false);
                          }}
                          className="rounded border border-[var(--input)] bg-white px-2 py-1 text-xs"
                        >
                          <option value="reattempt">Book Reattempt</option>
                          <option value="address">Update Address</option>
                          <option value="payment_mode">Switch to Prepaid</option>
                          <option value="rto">Confirm RTO</option>
                        </select>
                      </div>

                      {actionType === "reattempt" && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <input
                            type="date"
                            aria-label="Reattempt date"
                            value={reattemptDate}
                            onChange={(e) => setReattemptDate(e.target.value)}
                            className="rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
                          />
                          <select
                            aria-label="Reattempt slot"
                            value={reattemptSlot}
                            onChange={(e) => setReattemptSlot(e.target.value as typeof reattemptSlot)}
                            className="rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
                          >
                            <option value="morning">morning</option>
                            <option value="afternoon">afternoon</option>
                            <option value="evening">evening</option>
                          </select>
                          <input
                            type="text"
                            aria-label="Delivery note"
                            placeholder="Note (optional)"
                            value={reattemptNote}
                            onChange={(e) => setReattemptNote(e.target.value)}
                            className="rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
                          />
                        </div>
                      )}

                      {actionType === "address" && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <input
                            type="text"
                            placeholder="House / Street (line1)"
                            value={addrLine1}
                            onChange={(e) => setAddrLine1(e.target.value)}
                            className="rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                          />
                          <input
                            type="text"
                            placeholder="Landmark (optional)"
                            value={addrLandmark}
                            onChange={(e) => setAddrLandmark(e.target.value)}
                            className="rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
                          />
                          <div className="flex gap-2">
                            <input
                              type="text"
                              placeholder="City"
                              value={addrCity}
                              onChange={(e) => setAddrCity(e.target.value)}
                              className="w-1/2 rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
                            />
                            <input
                              type="text"
                              placeholder="6-digit Pincode"
                              value={addrPincode}
                              onChange={(e) => setAddrPincode(e.target.value)}
                              className="w-1/2 rounded border border-[var(--input)] bg-white px-2.5 py-1.5 font-mono text-xs"
                            />
                          </div>
                        </div>
                      )}

                      {actionType === "payment_mode" && (
                        <p className="text-xs text-[var(--muted-foreground)]">
                          Switches payment mode to PREPAID_PENDING and triggers payment link on TMS.
                        </p>
                      )}

                      {actionType === "rto" && (
                        <select
                          aria-label="RTO reason"
                          value={rtoReason}
                          onChange={(e) => setRtoReason(e.target.value)}
                          className="w-full rounded border border-[var(--input)] bg-white px-2.5 py-1.5 text-xs"
                        >
                          {FIXED_RTO_REASONS.map((reason) => (
                            <option key={reason} value={reason}>
                              {reason}
                            </option>
                          ))}
                        </select>
                      )}

                      <div className="mt-3 flex items-center justify-end gap-2">
                        {!confirmPending ? (
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => setConfirmPending(true)}
                            disabled={actionBusy}
                          >
                            Review & Execute
                          </Button>
                        ) : (
                          <>
                            <span className="text-xs font-medium text-[#17252A]">
                              Confirm {actionType} TMS write?
                            </span>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setConfirmPending(false)}
                              disabled={actionBusy}
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={() => void handleExecuteAgentAction()}
                              disabled={actionBusy}
                            >
                              {actionBusy ? "Executing..." : "Confirm & Write TMS"}
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Right: Customer/Address + TMS Proof Panel + Append-Only Timeline */}
        <div
          className={`space-y-4 min-[900px]:col-span-5 ${
            mobileTab === "proof" ? "block" : "hidden min-[900px]:block"
          }`}
        >
          {/* Customer & Address */}
          <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <h2 className="text-sm font-semibold">Customer & Address</h2>
            <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
              <div>
                <dt className="text-[var(--muted-foreground)]">Customer</dt>
                <dd className="font-medium">{data.shipment.customerName ?? "—"}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">Phone (masked)</dt>
                <dd className="font-mono">{data.shipment.phoneMasked ?? "—"}</dd>
              </div>
              <div className="col-span-2">
                <dt className="text-[var(--muted-foreground)]">Address</dt>
                <dd className="font-medium">
                  {[
                    data.shipment.line1,
                    data.shipment.landmark,
                    `${data.shipment.city ?? ""} ${data.shipment.pincode ?? ""}`.trim(),
                  ]
                    .filter(Boolean)
                    .join(" · ") || "—"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">COD / Payment</dt>
                <dd className="font-mono">
                  ₹{data.shipment.codAmount ?? 0} · {data.shipment.paymentMode ?? "COD"}
                </dd>
              </div>
              <div>
                <dt className="text-[var(--muted-foreground)]">Courier remark</dt>
                <dd>{data.ndr?.courierRemark ?? "—"}</dd>
              </div>
            </dl>
          </section>

          {/* TMS Proof Panel */}
          <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <h2 className="text-sm font-semibold">TMS Proof Panel</h2>
            {data.operations.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--muted-foreground)]">
                No TMS write operations yet.
              </p>
            ) : (
              <div className="mt-3 space-y-3">
                {data.operations.map((op) => {
                  const attempts = Array.isArray(op.attemptLog)
                    ? (op.attemptLog as AttemptEntry[])
                    : [];
                  return (
                    <div
                      key={op.id}
                      className="rounded-md border border-[var(--border)] bg-[var(--background)] p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold">{op.opType}</span>
                        <span
                          className={`rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            op.status === "succeeded"
                              ? "bg-[#0B5563]/12 text-[#0B5563]"
                              : op.status === "failed"
                                ? "bg-[#C8362D]/12 text-[#C8362D]"
                                : "bg-[#F5B301]/25 text-[#17252A]"
                          }`}
                        >
                          {op.status}
                        </span>
                      </div>
                      <div className="mt-1.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                        Idempotency-Key: {op.idempotencyKey}
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-[var(--muted-foreground)]">
                        Attempts: {op.attempts} · Actor: {op.requestedBy} · Verified:{" "}
                        {fmtTime(op.verifiedAt)}
                      </div>
                      <pre className="mt-2 overflow-x-auto rounded bg-white p-2 font-mono text-[11px] text-[var(--foreground)]">
                        {JSON.stringify(op.payload)}
                      </pre>
                      {attempts.length > 0 && (
                        <div className="mt-2 space-y-1">
                          <div className="text-[11px] font-semibold text-[var(--muted-foreground)]">
                            Attempt trail:
                          </div>
                          {attempts.map((a, idx) => (
                            <div
                              key={idx}
                              className="flex flex-wrap items-center justify-between gap-1 rounded bg-white px-2 py-1 font-mono text-[11px]"
                            >
                              <span>
                                #{a.attempt} {a.outcome}
                                {a.code ? ` (${a.code})` : ""}
                                {a.replay ? " [replay]" : ""}
                              </span>
                              <span className="text-[var(--muted-foreground)]">
                                HTTP {a.httpStatus} · {fmtTime(a.at)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Append-Only Timeline */}
          <section className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <h2 className="text-sm font-semibold">Timeline</h2>
            {data.timeline.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--muted-foreground)]">No timeline entries yet.</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {data.timeline.map((ev) => {
                  const isSimulation =
                    ev.actor === "simulation" ||
                    ev.type === "tms_op_simulated_drop" ||
                    ev.type === "simulation_armed";
                  return (
                    <li
                      key={ev.id}
                      className={`rounded-md border p-2.5 text-xs ${
                        isSimulation
                          ? "border-[#F5B301] bg-[#F5B301]/15"
                          : "border-[var(--border)] bg-[var(--background)]"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] font-semibold">{ev.type}</span>
                          {isSimulation && (
                            <span className="rounded bg-[#F5B301] px-1.5 py-0.5 text-[10px] font-bold text-[#17252A]">
                              SIMULATION
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[10px] text-[var(--muted-foreground)]">
                          {ev.actor} · {fmtTime(ev.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 text-[var(--foreground)]">{ev.summary}</p>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
