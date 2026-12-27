"use client";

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
      <aside className="hidden w-56 shrink-0 flex-col justify-between border-r border-[var(--border)] bg-[var(--card)] p-4 min-[900px]:flex">
        <div>
          <div className="border-b border-[var(--border)] pb-4">
            <Link href="/overview" className="block">
              <span className="font-mono text-xs uppercase tracking-widest text-[var(--muted-foreground)]">
                WapasMat
              </span>
              <div className="mt-0.5 text-base font-semibold text-[var(--foreground)]">
                NDR Rescue Desk
              </div>
            </Link>
          </div>

          <nav className="mt-4 flex flex-col gap-1" aria-label="Primary">
            {navItems.map((item) => {
              const Icon = item.icon;
              const active =
                pathname === item.href || (item.href === "/queue" && pathname.startsWith("/shipments"));
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? "bg-[#14213D] text-white"
                      : "text-[var(--foreground)] hover:bg-[var(--muted)]"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="border-t border-[var(--border)] pt-4">
          <div className="truncate text-xs font-medium text-[var(--foreground)]">
            {agentName || "NDR Agent"}
          </div>
          <div className="truncate font-mono text-[11px] text-[var(--muted-foreground)]">
            {agentEmail}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-3 w-full justify-start gap-2"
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
        <header className="flex items-center justify-between border-b border-[var(--border)] bg-[var(--card)] px-4 py-3 min-[900px]:hidden">
          <Link href="/overview" className="text-sm font-semibold text-[var(--foreground)]">
            WapasMat · NDR Desk
          </Link>
          <Button type="button" variant="outline" size="sm" onClick={handleSignOut} disabled={signingOut}>
            Sign out
          </Button>
        </header>

        <main className="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">{children}</main>
      </div>

      {/* Mobile Bottom Bar (<900px) */}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-[var(--border)] bg-[var(--card)] min-[900px]:hidden"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active =
            pathname === item.href || (item.href === "/queue" && pathname.startsWith("/shipments"));
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex flex-1 items-center justify-center gap-2 py-3 text-xs font-medium ${
                active ? "bg-[#14213D] text-white" : "text-[var(--foreground)]"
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
