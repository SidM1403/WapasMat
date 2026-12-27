import { notFound } from "next/navigation";
import { CustomerChatClient } from "@/components/customer-chat-client";
import { getDb } from "@/db/client";
import { getChatViewByToken } from "@/server/console-queries";

export const dynamic = "force-dynamic";

export default async function CustomerChatPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  if (!token || token.length < 16) {
    notFound();
  }

  let initial: Awaited<ReturnType<typeof getChatViewByToken>>;
  try {
    const db = getDb();
    initial = await getChatViewByToken(db, token);
  } catch {
    notFound();
  }

  return <CustomerChatClient token={token} initial={initial} />;
}
