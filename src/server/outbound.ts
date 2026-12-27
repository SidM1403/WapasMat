import { and, eq, sql } from "drizzle-orm";
import type { DbClient } from "@/db/client";
import { conversations, messages, optOuts } from "@/db/schema";
import { log } from "./log";

export type OutboundSender = "bot" | "agent" | "system";

export interface SendOutboundInput {
  tenantId: string;
  conversationId: string;
  phoneHash: string | null;
  sender: OutboundSender;
  body: string;
  templateKey?: string | null;
  clientMsgId?: string | null;
  allowOptOutAck?: boolean;
  now?: Date;
}

export interface SendOutboundResult {
  sent: boolean;
  reason?: "opted_out" | "human_mode";
  message: typeof messages.$inferSelect | null;
}

/**
 * Single authorized entry point for creating outbound messages (Rule 6).
 * Enforces opt-out blocking and human takeover mode immediately before persisting.
 */
export async function sendOutbound(
  db: DbClient,
  input: SendOutboundInput,
): Promise<SendOutboundResult> {
  const now = input.now ?? new Date();

  return db.transaction(async (tx) => {
    const [conv] = await tx
      .select({
        id: conversations.id,
        state: conversations.state,
        mode: conversations.mode,
      })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .limit(1);

    if (!conv) {
      throw new Error(`Conversation ${input.conversationId} not found`);
    }

    if (!input.allowOptOutAck) {
      if (conv.state === "OPTED_OUT") {
        return { sent: false, reason: "opted_out" as const, message: null };
      }
      if (input.phoneHash) {
        const [opted] = await tx
          .select({ tenantId: optOuts.tenantId })
          .from(optOuts)
          .where(and(eq(optOuts.tenantId, input.tenantId), eq(optOuts.phoneHash, input.phoneHash)))
          .limit(1);
        if (opted) {
          return { sent: false, reason: "opted_out" as const, message: null };
        }
      }
    }

    if (input.sender === "bot" && conv.mode === "human" && !input.allowOptOutAck) {
      return { sent: false, reason: "human_mode" as const, message: null };
    }

    const [inserted] = await tx
      .insert(messages)
      .values({
        conversationId: input.conversationId,
        direction: "outbound",
        sender: input.sender,
        body: input.body,
        clientMsgId: input.clientMsgId ?? null,
        templateKey: input.templateKey ?? null,
        createdAt: now,
      })
      .returning();

    await tx
      .update(conversations)
      .set({
        firstOutboundAt: sql`coalesce(${conversations.firstOutboundAt}, ${now.toISOString()}::timestamptz)`,
      })
      .where(eq(conversations.id, input.conversationId));

    log.info("outbound_message_sent", {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      state: conv.state,
      mode: conv.mode,
      ok: true,
    });

    return { sent: true, message: inserted ?? null };
  });
}
