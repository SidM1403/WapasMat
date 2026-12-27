import Link from "next/link";
import { ArrowRight, ExternalLink, ShieldCheck, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";

const STEPS = [
  {
    step: "1",
    title: "Delivery fails",
    detail:
      "NDR events sync from the Dellivery TMS through webhook hints and resumable paginated polling.",
  },
  {
    step: "2",
    title: "Customer chats in their language",
    detail:
      "A mobile web chat reaches out in English, Hinglish, Hindi, or Tamil to confirm a fix or opt out.",
  },
  {
    step: "3",
    title: "TMS update is verified",
    detail:
      "Only confirmed intents write back, and every update is read back from the TMS before saying done.",
  },
] as const;

export default function HomePage() {
  return (
    <main className="min-h-screen bg-[var(--background)] text-[var(--foreground)]">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6 sm:py-12">
        {/* Hero */}
        <header className="rounded-md border border-[var(--border)] bg-[var(--card)] p-5 sm:p-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center rounded bg-[#E8A317] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#14213D]">
              NDR Rescue
            </span>
            <a
              href="https://github.com/SidM1403/WapasMat"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--foreground)] hover:underline"
            >
              GitHub <ExternalLink className="h-3.5 w-3.5" />
            </a>
          </div>

          <h1 className="mt-4 text-2xl font-bold tracking-tight text-[var(--foreground)] sm:text-3xl">
            WapasMat
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[var(--muted-foreground)] sm:text-base">
            Rescues failed cash-on-delivery deliveries through multilingual customer chat with
            confirmed courier updates.
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button asChild size="default">
              <Link href="/login">
                Open ops desk <ArrowRight className="ml-2 h-4 w-4" />
              </Link>
            </Button>
            <Button asChild variant="outline" size="default">
              <a
                href="https://github.com/SidM1403/WapasMat"
                target="_blank"
                rel="noreferrer"
              >
                View on GitHub <ExternalLink className="ml-2 h-3.5 w-3.5" />
              </a>
            </Button>
          </div>
        </header>

        {/* Three Steps */}
        <section aria-label="How WapasMat works" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {STEPS.map((item) => (
            <div
              key={item.step}
              className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4"
            >
              <div className="inline-flex h-6 w-6 items-center justify-center rounded bg-[#14213D] font-mono text-xs font-semibold text-white">
                {item.step}
              </div>
              <h2 className="mt-3 text-sm font-semibold text-[var(--foreground)]">{item.title}</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
                {item.detail}
              </p>
            </div>
          ))}
        </section>

        {/* Safety + Takeover */}
        <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#177E5B]" />
              <h2 className="text-sm font-semibold text-[var(--foreground)]">
                Lost-reply protection
              </h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
              Every write stores a Postgres outbox row and UUID Idempotency-Key first, then verifies
              the shipment via GET before any replay so dropped responses never double-write.
            </p>
          </div>

          <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-4">
            <div className="flex items-center gap-2">
              <UserCheck className="h-4 w-4 shrink-0 text-[#14213D]" />
              <h2 className="text-sm font-semibold text-[var(--foreground)]">Human takeover</h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
              Ops agents can pause AI with optimistic version checks, send guarded messages, run
              validated TMS actions, or hand conversations back anytime.
            </p>
          </div>
        </section>

        {/* Test Login */}
        <section className="rounded-md border border-[var(--border)] bg-[var(--muted)] p-4 sm:p-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-xs font-semibold uppercase tracking-wide text-[var(--foreground)]">
                Test login (ops desk)
              </h2>
              <p className="mt-1 font-mono text-xs text-[var(--muted-foreground)]">
                Email: <span className="text-[var(--foreground)]">ops@wapasmat.local</span> ·
                Password: <span className="text-[var(--foreground)]">WapasMatDemo!2026</span>
              </p>
            </div>
            <Button asChild variant="secondary" size="sm" className="w-fit">
              <Link href="/login">Go to sign in</Link>
            </Button>
          </div>
        </section>
      </div>
    </main>
  );
}
