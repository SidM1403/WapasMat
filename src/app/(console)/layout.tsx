import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ConsoleShell } from "@/components/console-shell";
import { getDb } from "@/db/client";
import { agents } from "@/db/schema";
import { getServerSession } from "@/server/session-server";

export const dynamic = "force-dynamic";

export default async function ConsoleLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession();
  if (!session) {
    redirect("/login");
  }

  let agentName: string | null = null;
  try {
    const db = getDb();
    const [row] = await db
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.id, session.agentId))
      .limit(1);
    agentName = row?.name ?? null;
  } catch {
    agentName = null;
  }

  return (
    <ConsoleShell agentEmail={session.email} agentName={agentName}>
      {children}
    </ConsoleShell>
  );
}
