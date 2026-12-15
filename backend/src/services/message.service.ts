/**
 * Messages: saving, conversation history, and offline sync.
 *
 * Delivery guarantees this module provides to the real-time layer:
 *  - A message is written to PostgreSQL BEFORE anyone is told about it, so a
 *    server restart never loses an accepted message.
 *  - Every message has a global, increasing `id`. A reconnecting client asks
 *    for "everything after the last id I have" and gets each missed message
 *    exactly once, in order.
 *  - Optional `clientMessageId` makes sending idempotent: if a client re-sends
 *    after a network drop, the stored copy is returned instead of a duplicate.
 */
import { prisma } from "../db/prisma.js";
import { chatEvents } from "../realtime/events.js";
import { Prisma } from "../generated/prisma/client.js";
import { assertMember, getMemberIds } from "./conversation.service.js";
import { senderSelect, toMessageDTO, type MessageDTO } from "./dto.js";

export interface SendMessageResult {
  message: MessageDTO;
  /** Everyone who should receive the message (all members, including the sender's other devices). */
  recipientIds: number[];
  /** True when this was a retry of an already-stored message (do NOT broadcast it again). */
  duplicate: boolean;
}

/**
 * Stores a message in a conversation the sender belongs to.
 * Emits "message:created" for new (non-duplicate) messages.
 */
export async function sendMessage(input: {
  senderId: number;
  conversationId: number;
  content: string;
  clientMessageId?: string;
}): Promise<SendMessageResult> {
  const { senderId, conversationId, content, clientMessageId } = input;
  await assertMember(conversationId, senderId);

  // Retry of a message we already have? Return the stored copy.
  if (clientMessageId) {
    const existing = await findByClientId(senderId, clientMessageId);
    if (existing) return { message: existing, recipientIds: await getMemberIds(conversationId), duplicate: true };
  }

  let message: MessageDTO;
  try {
    const [row] = await prisma.$transaction([
      prisma.message.create({
        data: { conversationId, senderId, content, clientMessageId: clientMessageId ?? null },
        include: { sender: senderSelect },
      }),
      prisma.conversation.update({ where: { id: conversationId }, data: { lastMessageAt: new Date() } }),
    ]);
    message = toMessageDTO(row);
  } catch (err) {
    // Two copies of the same retry arrived at once: the unique index stopped the second.
    if (clientMessageId && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const existing = await findByClientId(senderId, clientMessageId);
      if (existing) return { message: existing, recipientIds: await getMemberIds(conversationId), duplicate: true };
    }
    throw err;
  }

  // The sender obviously has their own message.
  await prisma.conversationMember.updateMany({
    where: { conversationId, userId: senderId, lastDeliveredMessageId: { lt: message.id } },
    data: { lastDeliveredMessageId: message.id, lastReadMessageId: message.id },
  });

  const recipientIds = await getMemberIds(conversationId);
  chatEvents.emit("message:created", { message, recipientIds });
  return { message, recipientIds, duplicate: false };
}

async function findByClientId(senderId: number, clientMessageId: string): Promise<MessageDTO | null> {
  const row = await prisma.message.findUnique({
    where: { senderId_clientMessageId: { senderId, clientMessageId } },
    include: { sender: senderSelect },
  });
  return row ? toMessageDTO(row) : null;
}

export interface HistoryPage {
  messages: MessageDTO[]; // oldest first
  hasMore: boolean; // true if older messages exist (load with before = messages[0].id)
}

/**
 * Conversation history, newest page first, returned oldest -> newest.
 *   - no `before`: the latest `limit` messages
 *   - `before`:    the `limit` messages just older than that id (scroll up)
 *   - `after`:     messages newer than that id (catch up one chat)
 */
export async function getHistory(
  conversationId: number,
  userId: number,
  opts: { before?: number; after?: number; limit?: number } = {},
): Promise<HistoryPage> {
  await assertMember(conversationId, userId);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);

  if (opts.after !== undefined) {
    const rows = await prisma.message.findMany({
      where: { conversationId, id: { gt: opts.after } },
      orderBy: { id: "asc" },
      take: limit + 1,
      include: { sender: senderSelect },
    });
    return { messages: rows.slice(0, limit).map(toMessageDTO), hasMore: rows.length > limit };
  }

  const rows = await prisma.message.findMany({
    where: { conversationId, ...(opts.before !== undefined ? { id: { lt: opts.before } } : {}) },
    orderBy: { id: "desc" },
    take: limit + 1,
    include: { sender: senderSelect },
  });
  const hasMore = rows.length > limit;
  return { messages: rows.slice(0, limit).reverse().map(toMessageDTO), hasMore };
}

export interface SyncResult {
  messages: MessageDTO[]; // oldest first, across all the user's conversations
  /** Highest id in this batch (or the input cursor if empty). Store it and pass it as `since` next time. */
  cursor: number;
  /** More missed messages remain: call sync again with the new cursor. */
  hasMore: boolean;
}

/**
 * Offline sync: every message the user missed, across all their conversations.
 *
 *  - With `since` (recommended): the client sends the highest message id it
 *    has stored; the server returns everything newer. Works per device.
 *  - Without `since`: the server uses its own per-conversation
 *    `lastDeliveredMessageId` cursors (advanced by `acknowledgeDelivery`).
 *
 * Call this when a socket (re)connects, then push the result to that socket.
 */
export async function getMissedMessages(
  userId: number,
  opts: { since?: number; limit?: number } = {},
): Promise<SyncResult> {
  const limit = Math.min(Math.max(opts.limit ?? 500, 1), 1000);
  const memberships = await prisma.conversationMember.findMany({
    where: { userId },
    select: { conversationId: true, lastDeliveredMessageId: true },
  });
  if (memberships.length === 0) return { messages: [], cursor: opts.since ?? 0, hasMore: false };

  const where: Prisma.MessageWhereInput =
    opts.since !== undefined
      ? { conversationId: { in: memberships.map((m) => m.conversationId) }, id: { gt: opts.since } }
      : {
          OR: memberships.map((m) => ({
            conversationId: m.conversationId,
            id: { gt: m.lastDeliveredMessageId },
          })),
        };

  const rows = await prisma.message.findMany({
    where,
    orderBy: { id: "asc" },
    take: limit + 1,
    include: { sender: senderSelect },
  });
  const messages = rows.slice(0, limit).map(toMessageDTO);
  const cursor = messages.length ? messages[messages.length - 1]!.id : (opts.since ?? 0);
  return { messages, cursor, hasMore: rows.length > limit };
}

/**
 * Records that the user's device received messages up to `messageId`.
 *  - with `conversationId`: only that conversation's cursor moves
 *    (use when acking a single live message)
 *  - without: all the user's conversations move (use after a full sync batch)
 * Cursors only ever move forward.
 */
export async function acknowledgeDelivery(userId: number, messageId: number, conversationId?: number): Promise<void> {
  await prisma.conversationMember.updateMany({
    where: { userId, ...(conversationId ? { conversationId } : {}), lastDeliveredMessageId: { lt: messageId } },
    data: { lastDeliveredMessageId: messageId },
  });
}
