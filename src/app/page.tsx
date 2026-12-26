import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-12">
      <div className="rounded-md border border-[var(--border)] bg-[var(--card)] p-8">
        <p className="font-mono text-xs uppercase tracking-wider text-[var(--muted-foreground)]">
          WapasMat · NDR Rescue
        </p>
        <h1 className="mt-2 text-2xl font-semibold text-[var(--foreground)]">
          Every failed delivery gets a second knock.
        </h1>
        <p className="mt-3 text-sm text-[var(--muted-foreground)]">
          Phase P1 skeleton is live. Ops console and customer chat surfaces are wired in upcoming
          phases.
        </p>
        <div className="mt-6 flex gap-3">
          <Button asChild>
            <Link href="/api/health">Check /api/health</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
