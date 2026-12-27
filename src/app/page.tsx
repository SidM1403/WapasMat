import { redirect } from "next/navigation";
import { getServerSession } from "@/server/session-server";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getServerSession();
  if (session) {
    redirect("/overview");
  }
  redirect("/login");
}
