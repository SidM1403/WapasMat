"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("ops@wapasmat.local");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const resp = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!resp.ok) {
        const data = (await resp.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(data?.error?.message || "Invalid email or password");
        return;
      }
      router.push("/queue");
      router.refresh();
    } catch {
      setError("Network error while signing in");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--background)] px-4 py-10">
      <div className="w-full max-w-sm rounded-lg border border-[var(--border)] border-t-4 border-t-[#0B5563] bg-[var(--card)] p-6">
        <div className="flex items-center gap-2.5">
          <Image
            src="/icon.svg"
            alt=""
            width={28}
            height={28}
            unoptimized
            className="h-7 w-7 shrink-0 rounded-md"
          />
          <p className="text-xs font-semibold text-[#0B5563]">WapasMat · NDR Rescue</p>
        </div>
        <h1 className="mt-1 text-xl font-bold text-[var(--foreground)]">
          Sign in to Ops Console
        </h1>
        <p className="mt-1 text-xs text-[var(--muted-foreground)]">
          Every failed delivery gets a second knock.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="email" className="block text-xs font-semibold text-[var(--foreground)]">
              Email
            </label>
            <input
              id="email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-md border border-[var(--input)] bg-white px-3 py-2 text-sm text-[var(--foreground)] focus:border-[#0B5563] focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-xs font-semibold text-[var(--foreground)]">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-[var(--input)] bg-white px-3 py-2 text-sm text-[var(--foreground)] focus:border-[#0B5563] focus:outline-none"
            />
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-[#C8362D]/35 bg-[#C8362D]/10 px-3 py-2 text-xs font-medium text-[#C8362D]"
            >
              {error}
            </div>
          )}

          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? "Signing in..." : "Sign in"}
          </Button>
        </form>

        <div className="mt-5 rounded-md border border-[var(--border)] bg-[var(--muted)] p-3 text-xs text-[var(--muted-foreground)]">
          <div className="font-semibold text-[var(--foreground)]">Demo credentials</div>
          <div className="mt-1 font-mono text-[11px]">
            Email: ops@wapasmat.local
            <br />
            Password: WapasMatDemo!2026
          </div>
        </div>
      </div>
    </main>
  );
}
