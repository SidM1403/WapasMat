"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { RefreshCw, Send } from "lucide-react";
import { useVisibilityPoll } from "./use-visibility-poll";

interface ChatMessage {
  id: string;
  direction: string;
  sender: string;
  body: string;
  createdAt: string | null;
}

interface InitialChatState {
  brand: string;
  awbLast4: string;
  state: string;
  closed: boolean;
  optedOut: boolean;
  messages: ChatMessage[];
}

function makeClientMsgId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function formatTime(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function CustomerChatClient({
  token,
  initial,
}: {
  token: string;
  initial: InitialChatState;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>(initial.messages);
  const [closed, setClosed] = useState(initial.closed);
  const [optedOut, setOptedOut] = useState(initial.optedOut);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failedSend, setFailedSend] = useState<{ text: string; clientMsgId: string } | null>(null);
  const [pollError, setPollError] = useState(false);
  const endRef = useRef<HTMLDivElement | null>(null);

  const pollChat = useCallback(async () => {
    try {
      const resp = await fetch(`/api/chat/${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as InitialChatState;
      setMessages(data.messages);
      setClosed(data.closed);
      setOptedOut(data.optedOut);
      setPollError(false);
    } catch {
      setPollError(true);
    }
  }, [token]);

  useVisibilityPoll(pollChat, 2000, !closed);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, sending]);

  async function dispatchMessage(text: string, clientMsgId: string) {
    setSending(true);
    setFailedSend(null);
    try {
      const resp = await fetch(`/api/chat/${encodeURIComponent(token)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, clientMsgId }),
      });
      if (!resp.ok) {
        if (resp.status === 410) {
          setClosed(true);
          return;
        }
        throw new Error(`HTTP ${resp.status}`);
      }
      setDraft("");
      await pollChat();
    } catch {
      setFailedSend({ text, clientMsgId });
    } finally {
      setSending(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || sending || closed) return;
    await dispatchMessage(trimmed, makeClientMsgId());
  }

  return (
    <div className="mx-auto flex h-[100dvh] max-h-[100dvh] w-full max-w-[360px] flex-col overflow-hidden border-x border-[var(--border)] bg-[var(--background)] sm:max-w-[420px]">
      {/* Header */}
      <header className="shrink-0 border-b border-[#08444F] bg-[#0B5563] px-4 py-3 text-white">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <Image
              src="/icon.svg"
              alt=""
              width={32}
              height={32}
              unoptimized
              className="h-8 w-8 shrink-0 rounded-lg ring-1 ring-white/20"
            />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-bold">{initial.brand}</h1>
              <p className="text-[11px] text-white/80">
                Automated assistant · Order ...{initial.awbLast4}
              </p>
            </div>
          </div>
          {closed && (
            <span className="shrink-0 rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-medium">
              Chat closed
            </span>
          )}
        </div>
        <p className="mt-1.5 text-[11px] text-white/75">
          Reply STOP anytime to opt out of delivery messages.
        </p>
      </header>

      {pollError && (
        <div className="shrink-0 bg-[#F5B301]/25 px-3 py-1 text-center text-[11px] font-medium text-[#17252A]">
          Connecting...
        </div>
      )}

      {/* Messages */}
      <div className="min-h-0 flex-1 space-y-3 overflow-x-hidden overflow-y-auto px-3 py-4 font-sans">
        {messages.map((m) => {
          const isCustomer = m.direction === "inbound";
          return (
            <div
              key={m.id}
              className={`flex min-w-0 flex-col ${isCustomer ? "items-end" : "items-start"}`}
            >
              {m.sender === "agent" && (
                <span className="mb-0.5 px-1 text-[11px] font-semibold text-[#0B5563]">
                  Support Agent
                </span>
              )}
              <div
                className={`max-w-[85%] break-words [overflow-wrap:anywhere] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                  isCustomer
                    ? "rounded-br-sm bg-[#0B5563] text-white"
                    : "rounded-bl-sm border border-[var(--border)] bg-white text-[#17252A]"
                }`}
              >
                {m.body}
              </div>
              {m.createdAt && (
                <span className="mt-0.5 px-1 font-mono text-[10px] text-[var(--muted-foreground)]">
                  {formatTime(m.createdAt)}
                </span>
              )}
            </div>
          );
        })}

        {sending && (
          <div className="flex items-start">
            <div className="rounded-2xl rounded-bl-sm border border-[var(--border)] bg-white px-3.5 py-2 text-xs text-[var(--muted-foreground)]">
              Typing...
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      {/* Retry / Closed Banner */}
      {failedSend && (
        <div className="shrink-0 border-t border-[#C8362D]/35 bg-[#C8362D]/10 px-3 py-2 text-xs text-[#C8362D]">
          <button
            type="button"
            onClick={() => void dispatchMessage(failedSend.text, failedSend.clientMsgId)}
            className="flex w-full items-center justify-center gap-1.5 font-medium underline"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Send failed — tap to retry with same ID
          </button>
        </div>
      )}

      {closed && (
        <div className="shrink-0 border-t border-[var(--border)] bg-[var(--muted)] px-3 py-2.5 text-center text-xs font-medium text-[var(--muted-foreground)]">
          {optedOut
            ? "You have opted out and will not receive further messages."
            : "This conversation is closed."}
        </div>
      )}

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="flex w-full shrink-0 items-center gap-2 border-t border-[var(--border)] bg-white p-2.5"
      >
        <input
          type="text"
          aria-label="Reply message"
          placeholder={closed ? "Messaging disabled" : "Type your reply..."}
          disabled={sending || closed}
          maxLength={1000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="w-0 min-w-0 flex-1 rounded-full border border-[var(--input)] bg-[var(--background)] px-3.5 py-2 text-sm text-[#17252A] focus:border-[#0B5563] focus:outline-none disabled:opacity-60"
        />
        <button
          type="submit"
          aria-label="Send reply"
          disabled={sending || closed || !draft.trim()}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#D99B00] bg-[#F5B301] text-[#17252A] transition-colors hover:bg-[#E2A300] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
