/**
 * Conversations (both direct chats and groups): membership checks, listing,
 * and creating one-to-one chats.
 */
import { prisma } from "../db/prisma.js";
import { badRequest, forbidden, notFound } from "../utils/errors.js";
import { chatEvents } from "../realtime/events.js";
import {
  membersInclude,
  senderSelect,
  toConversationDTO,
  toMessageDTO,
  type ConversationDTO,
  type ConversationSummaryDTO,
} from "./dto.js";
import { Prisma, type MemberRole } from "../generated/prisma/client.js";

/**
 * Ensures `userId` is a member of `conversationId` and returns the membership.
 * Every read/write on a conversation goes through this check, so users can
 * never read or post into a chat they are not part of.
 */
export async function assertMember(conversationId: number, userId: number) {
  const membership = await prisma.conversationMember.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
    include: { conversation: { select: { type: true } } },
  });
  if (!membership) {
    const exists = await prisma.conversation.count({ where: { id: conversationId } });
    if (!exists) throw notFound("Conversation not found", "CONVERSATION_NOT_FOUND");
    throw forbidden("You are not a member of this conversation", "NOT_A_MEMBER");
  }
  return membership as typeof membership & { role: MemberRole };
}

/** User ids of everyone in a conversation (the socket layer uses this to route messages). */
export async function getMemberIds(conversationId: number): Promise<number[]> {
  const rows = await prisma.conversationMember.findMany({
    where: { conversationId },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

/** Conversation ids the user belongs to (the socket layer can join one room per id on connect). */
export async function getUserConversationIds(userId: number): Promise<number[]> {
  const rows = await prisma.conversationMember.findMany({ where: { userId }, select: { conversationId: true } });
  return rows.map((r) => r.conversationId);
}

/** Loads a conversation with its members (no membership check). */
export async function loadConversation(conversationId: number): Promise<ConversationDTO> {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    include: membersInclude,
  });
  if (!conversation) throw notFound("Conversation not found", "CONVERSATION_NOT_FOUND");
  return toConversationDTO(conversation);
}

/** Conversation details, only if the requesting user is a member. */
export async function getConversation(conversationId: number, userId: number): Promise<ConversationDTO> {
  await assertMember(conversationId, userId);
  return loadConversation(conversationId);
}

/**
 * The user's chat list: every direct chat and group they are in, newest
 * activity first, each with its last message and unread count.
 */
export async function listConversations(userId: number): Promise<ConversationSummaryDTO[]> {
  const conversations = await prisma.conversation.findMany({
    where: { members: { some: { userId } } },
    include: {
      ...membersInclude,
      messages: { orderBy: { id: "desc" }, take: 1, include: { sender: senderSelect } },
    },
    orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
  });

  // Unread = messages from others with id above this user's read cursor.
  // One grouped query instead of one count per conversation.
  const unreadRows = await prisma.$queryRaw<{ conversation_id: number; unread: bigint }[]>`
    SELECT m.conversation_id, COUNT(*) AS unread
    FROM messages m
    JOIN conversation_members cm
      ON cm.conversation_id = m.conversation_id AND cm.user_id = ${userId}
    WHERE m.id > cm.last_read_message_id AND m.sender_id <> ${userId}
    GROUP BY m.conversation_id`;
  const unread = new Map(unreadRows.map((r) => [r.conversation_id, Number(r.unread)]));

  return conversations.map((c) => ({
    ...toConversationDTO(c),
    lastMessage: c.messages[0] ? toMessageDTO(c.messages[0]) : null,
    unreadCount: unread.get(c.id) ?? 0,
  }));
}

/**
 * Returns the one-to-one chat between two users, creating it the first time.
 * The `directKey` ("smallId:bigId") is unique in the database, so even if both
 * users start the chat at the same moment only one conversation is created.
 */
export async function getOrCreateDirectConversation(
  userId: number,
  otherUserId: number,
): Promise<{ conversation: ConversationDTO; created: boolean }> {
  if (userId === otherUserId) throw badRequest("You cannot start a chat with yourself", "SELF_CHAT");
  const other = await prisma.user.findUnique({ where: { id: otherUserId }, select: { id: true } });
  if (!other) throw notFound("User not found", "USER_NOT_FOUND");

  const directKey = [userId, otherUserId].sort((a, b) => a - b).join(":");

  const existing = await prisma.conversation.findUnique({ where: { directKey }, include: membersInclude });
  if (existing) return { conversation: toConversationDTO(existing), created: false };

  try {
    const created = await prisma.conversation.create({
      data: {
        type: "DIRECT",
        directKey,
        createdById: userId,
        members: { create: [{ userId }, { userId: otherUserId }] },
      },
      include: membersInclude,
    });
    const conversation = toConversationDTO(created);
    chatEvents.emit("conversation:created", { conversation, recipientIds: [userId, otherUserId] });
    return { conversation, created: true };
  } catch (err) {
    // Lost a race with the other user creating the same chat: return theirs.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const again = await prisma.conversation.findUniqueOrThrow({ where: { directKey }, include: membersInclude });
      return { conversation: toConversationDTO(again), created: false };
    }
    throw err;
  }
}

/** Moves the user's read cursor forward (never backwards). Used for unread counters. */
export async function markRead(conversationId: number, userId: number, messageId: number): Promise<void> {
  await assertMember(conversationId, userId);
  await prisma.conversationMember.updateMany({
    where: { conversationId, userId, lastReadMessageId: { lt: messageId } },
    data: { lastReadMessageId: messageId },
  });
  // Something read was obviously also delivered.
  await prisma.conversationMember.updateMany({
    where: { conversationId, userId, lastDeliveredMessageId: { lt: messageId } },
    data: { lastDeliveredMessageId: messageId },
  });
}
