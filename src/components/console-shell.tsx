"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { BarChart3, Inbox, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ConsoleShell({
  agentEmail,
  agentName,
  children,
}: {
  agentEmail: string;
  agentName: string | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [signingOut, setSigningOut] = useState(false);

  async function handleSignOut() {
    setSigningOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      router.push("/login");
      router.refresh();
    }
  }

  const navItems = [
    { href: "/overview", label: "Overview", icon: BarChart3 },
    { href: "/queue", label: "Queue", icon: Inbox },
  ];

  return (
    <div className="min-h-screen bg-[var(--background)] text-[var(--foreground)] md:flex">
      {/* Desktop Left Rail (>=900px) */}
      <aside className="hidden w-60 shrink-0 flex-col justify-between border-r border-[#08444F] bg-[#0B5563] p-4 text-white min-[900px]:flex">
        <div>
          <div className="border-b border-white/15 pb-4">
            <Link href="/overview" className="flex items-start gap-2.5 rounded-md">
              <Image
                src="/icon.svg"
                alt=""
                width={32}
                height={32}
                unoptimized
                className="mt-0.5 h-8 w-8 shrink-0 rounded-lg ring-1 ring-white/20"
              />
              <div>
                <div className="text-base font-bold leading-tight text-white">WapasMat</div>
                <div className="text-xs text-white/80">NDR Rescue Desk</div>
              </div>
            </Link>
          </div>

          <nav className="mt-4 flex flex-col gap-1.5" aria-label="Primary">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                pathname === item.href ||
                (item.href === "/queue" && pathname.startsWith("/shipments"));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors ${
                    active
                      ? "bg-[#F5B301] font-semibold text-[#17252A]"
                      : "font-medium text-white/90 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-white/15 pt-4">
          <div className="truncate text-xs font-semibold text-white">
            {agentName || "NDR Agent"}
          </div>
          <div className="truncate font-mono text-[11px] text-white/75">{agentEmail}</div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-3 w-full justify-start gap-2 border border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white"
            onClick={handleSignOut}
            disabled={signingOut}
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{signingOut ? "Signing out..." : "Sign out"}</span>
          </Button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col pb-16 min-[900px]:pb-0">
        <header className="flex items-center justify-between border-b border-[#08444F] bg-[#0B5563] px-4 py-3 text-white min-[900px]:hidden">
          <Link href="/overview" className="flex items-center gap-2 text-sm font-bold text-white">
            <Image
              src="/icon.svg"
              alt=""
              width={24}
              height={24}
              unoptimized
              className="h-6 w-6 shrink-0 rounded-md ring-1 ring-white/20"
            />
            <span>WapasMat · NDR Desk</span>
          </Link>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="border border-white/25 bg-white/10 text-white hover:bg-white/20 hover:text-white"
            onClick={handleSignOut}
            disabled={signingOut}
          >
            Sign out
          </Button>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
      </div>

      {/* Mobile Bottom Bar (<900px) */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-[var(--border)] bg-white min-[900px]:hidden"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active =
            pathname === item.href ||
            (item.href === "/queue" && pathname.startsWith("/shipments"));
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex flex-1 items-center justify-center gap-2 py-3 text-xs ${
                active
                  ? "border-t-2 border-[#F5B301] bg-[#0B5563] font-semibold text-white"
                  : "font-medium text-[var(--foreground)] hover:bg-[var(--muted)]"
              }`}
            >
              <Icon className="h-4 w-4" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
