import Image from "next/image";
import Link from "next/link";
import { ArrowRight, ExternalLink, Package, ShieldCheck, UserCheck } from "lucide-react";
import { Button } from "@/components/ui/button";

const GREETINGS = [
  {
    language: "English",
    text: "Hi, which day and time slot should we try delivering again?",
  },
  {
    language: "Hinglish",
    text: "Namaste, kal subah ya shaam delivery dobara bhejein?",
  },
  {
    language: "Hindi",
    text: "नमस्ते, कल किस दिन और समय पर डिलीवरी भेजें?",
  },
  {
    language: "Tamil",
    text: "வணக்கம், எந்த நாள் மற்றும் நேரத்தில் மீண்டும் டெலிவரி செய்யலாம்?",
  },
] as const;

const STEPS = [
  {
    step: "1",
    title: "Delivery fails",
    detail:
      "Failed delivery events arrive from the courier through webhooks and scheduled page syncs.",
  },
  {
    step: "2",
    title: "Customer chats in their language",
    detail:
      "A mobile web chat reaches out in English, Hinglish, Hindi, or Tamil so the customer can pick a slot, update an address, switch COD to prepaid, or reply STOP.",
  },
  {
    step: "3",
    title: "TMS update is verified",
    detail:
      "Only confirmed replies write to the courier, and each update is read back afterwards before marking the parcel resolved.",
  },
] as const;

export default function HomePage() {
  return (
    <div className="min-h-screen bg-white text-[#17252A]">
      {/* Sticky Full-Width Header */}
      <header className="sticky top-0 z-40 w-full border-b border-[var(--border)] bg-white">
        <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
          <Link href="/" className="flex items-center gap-2.5 rounded-md">
            <Image
              src="/icon.svg"
              alt=""
              width={32}
              height={32}
              unoptimized
              className="h-8 w-8 shrink-0 rounded-lg"
            />
            <span className="text-lg font-bold leading-none text-[#17252A]">WapasMat</span>
          </Link>

          <nav
            aria-label="Primary sections"
            className="order-3 flex w-full items-center gap-4 border-t border-[var(--border)] pt-2 text-xs font-semibold text-[#17252A] sm:order-2 sm:w-auto sm:border-t-0 sm:pt-0 sm:text-sm"
          >
            <a href="#how-it-works" className="hover:text-[#0B5563] hover:underline">
              How it works
            </a>
            <a href="#safety" className="hover:text-[#0B5563] hover:underline">
              Safety
            </a>
            <a
              href="https://github.com/SidM1403/WapasMat"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-[#0B5563] hover:underline"
            >
              GitHub <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </a>
          </nav>

          <div className="order-2 sm:order-3">
            <Button asChild size="sm">
              <Link href="/login">
                Open ops desk <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>
      </header>

      <main>
        {/* Band 1: White Hero */}
        <section className="w-full border-b border-[var(--border)] bg-white">
          <div className="mx-auto grid w-full max-w-[1200px] grid-cols-1 gap-8 px-4 py-10 sm:px-6 sm:py-14 lg:grid-cols-[1.1fr_0.9fr] lg:items-center">
            <div>
              <h1 className="text-3xl font-bold leading-tight text-[#17252A] sm:text-4xl">
                Every failed delivery gets a polite second knock.
              </h1>
              <p className="mt-3 max-w-xl text-base leading-relaxed text-[var(--muted-foreground)]">
                WapasMat contacts cash-on-delivery customers after a missed attempt, confirms what
                to do next in their own language, and checks the courier record after updating it.
              </p>

              <div className="mt-6 flex flex-wrap items-center gap-3">
                <Button asChild size="lg">
                  <Link href="/login">
                    Open ops desk <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </Button>
                <Button asChild variant="outline" size="lg">
                  <a
                    href="https://github.com/SidM1403/WapasMat"
                    target="_blank"
                    rel="noreferrer"
                  >
                    View on GitHub <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  </a>
                </Button>
              </div>
            </div>

            {/* Sample Hinglish Chat */}
            <aside
              aria-label="Sample Hinglish customer chat"
              className="overflow-hidden rounded-xl border border-[var(--border)] bg-white"
            >
              <div className="flex items-center justify-between bg-[#0B5563] px-4 py-2.5 text-white">
                <div className="flex items-center gap-2 text-xs font-semibold">
                  <Package className="h-3.5 w-3.5 text-[#F5B301]" aria-hidden="true" />
                  <span>Delivery assistant</span>
                </div>
                <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-medium text-white">
                  Hinglish
                </span>
              </div>

              <div className="space-y-2.5 bg-[#F3F8F8] p-4 text-xs leading-relaxed">
                <div className="max-w-[88%] rounded-2xl rounded-tl-sm border border-[var(--border)] bg-white px-3.5 py-2 text-[#17252A]">
                  Namaste! Aaj aapka parcel deliver nahi ho paaya. Delivery kis din aur kis time
                  bhejein?
                </div>
                <div className="ml-auto max-w-[78%] rounded-2xl rounded-tr-sm bg-[#0B5563] px-3.5 py-2 text-white">
                  Kal subah bhej dijiye
                </div>
                <div className="max-w-[88%] rounded-2xl rounded-tl-sm border border-[var(--border)] bg-white px-3.5 py-2 text-[#17252A]">
                  Theek hai, kal subah ke liye re-attempt schedule karein? Confirm karne ke liye
                  haan likhein.
                </div>
                <div className="ml-auto max-w-[60%] rounded-2xl rounded-tr-sm bg-[#0B5563] px-3.5 py-2 text-white">
                  haan
                </div>
                <div className="max-w-[88%] rounded-2xl rounded-tl-sm border border-[var(--border)] bg-white px-3.5 py-2 text-[#17252A]">
                  Dhanyavaad! Kal subah ka re-attempt book ho gaya hai.
                </div>
              </div>
            </aside>
          </div>
        </section>

        {/* Multilingual Greetings Strip */}
        <section
          aria-label="Supported chat languages"
          className="w-full border-b border-[var(--border)] bg-white"
        >
          <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
            <p className="mb-3 text-xs font-semibold text-[#0B5563]">
              Reaches customers in four languages
            </p>
            <div className="grid grid-cols-1 divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[#F3F8F8] sm:grid-cols-2 sm:divide-x lg:grid-cols-4 lg:divide-y-0">
              {GREETINGS.map((item) => (
                <div key={item.language} className="p-3.5">
                  <div className="text-xs font-bold text-[#0B5563]">{item.language}</div>
                  <p className="mt-1 text-sm leading-snug text-[#17252A]">{item.text}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Band 2: Pale Teal "How it works" */}
        <section
          id="how-it-works"
          aria-label="How WapasMat works"
          className="w-full border-b border-[var(--border)] bg-[#F3F8F8]"
        >
          <div className="mx-auto w-full max-w-[1200px] px-4 py-10 sm:px-6 sm:py-12">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-bold text-[#17252A]">How it works</h2>
              <p className="mt-1 text-sm text-[var(--muted-foreground)]">
                Three clear steps from a failed doorstep attempt to a verified courier update.
              </p>
            </div>

            <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-3">
              {STEPS.map((item) => (
                <div
                  key={item.step}
                  className="rounded-xl border border-[var(--border)] bg-white p-5"
                >
                  <div className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#F5B301] font-mono text-xs font-bold text-[#17252A]">
                    {item.step}
                  </div>
                  <h3 className="mt-3 text-base font-bold text-[#17252A]">{item.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--muted-foreground)]">
                    {item.detail}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Band 3: Peacock Blue "Safety" with white text */}
        <section id="safety" aria-label="Safety and human controls" className="w-full bg-[#0B5563] text-white">
          <div className="mx-auto w-full max-w-[1200px] px-4 py-10 sm:px-6 sm:py-12">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-bold text-white">Safety</h2>
              <p className="mt-1 text-sm text-white/85">
                Built so dropped network replies and messy conversations stay easy to recover.
              </p>
            </div>

            <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-xl border border-white/20 bg-[#08444F] p-5">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#F5B301] text-[#17252A]">
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="text-base font-bold text-white">Lost-reply protection</h3>
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-white/90">
                  Before sending an update to the courier, WapasMat saves an outbox record and a
                  unique idempotency key in Postgres. If a response drops on the network, it checks
                  the parcel first before trying again so retries avoid duplicate bookings.
                </p>
              </div>

              <div className="rounded-xl border border-white/20 bg-[#08444F] p-5">
                <div className="flex items-center gap-2.5">
                  <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#F5B301] text-[#17252A]">
                    <UserCheck className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <h3 className="text-base font-bold text-white">Human takeover</h3>
                </div>
                <p className="mt-2.5 text-sm leading-relaxed text-white/90">
                  Ops staff can pause automated replies with a version check, reply directly in the
                  thread, run validated courier updates, or hand the chat back to automation when
                  ready.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Closing Section & Test Login */}
        <section className="w-full bg-white">
          <div className="mx-auto flex w-full max-w-[1200px] flex-col justify-between gap-6 px-4 py-10 sm:px-6 lg:flex-row lg:items-center">
            <div className="max-w-xl">
              <h2 className="text-2xl font-bold text-[#17252A]">Try the ops desk</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--muted-foreground)]">
                Sign in to browse failed deliveries, run a test chat, inspect the knock trail, or
                simulate a dropped courier response.
              </p>
              <div className="mt-4">
                <Button asChild size="lg">
                  <Link href="/login">
                    Open ops desk <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[#F3F8F8] p-4 sm:min-w-[320px]">
              <div className="text-sm font-bold text-[#17252A]">Test login (ops desk)</div>
              <p className="mt-1 font-mono text-xs text-[var(--muted-foreground)]">
                Email: <span className="text-[#17252A]">ops@wapasmat.local</span>
                <br />
                Password: <span className="text-[#17252A]">WapasMatDemo!2026</span>
              </p>
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="w-full border-t border-[var(--border)] bg-[#F3F8F8]">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col justify-between gap-3 px-4 py-6 text-xs text-[var(--muted-foreground)] sm:flex-row sm:items-center sm:px-6">
          <div className="flex flex-wrap items-center gap-2 text-[#17252A]">
            <Image
              src="/icon.svg"
              alt=""
              width={24}
              height={24}
              unoptimized
              className="h-6 w-6 shrink-0 rounded-md"
            />
            <span className="font-bold">WapasMat</span>
            <span aria-hidden="true">·</span>
            <span>Prototype built for the Dellivery NDR Rescue brief</span>
          </div>
          <a
            href="https://github.com/SidM1403/WapasMat"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 font-semibold text-[#0B5563] hover:underline"
          >
            GitHub <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </footer>
    </div>
  );
}
