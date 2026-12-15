/**
 * Data Transfer Objects: the exact JSON shapes the API and socket events send
 * to clients. Mapping DB rows through these functions guarantees we never leak
 * internal fields such as `passwordHash`.
 */
import type { ConversationType, MemberRole } from "../generated/prisma/client.js";

export interface UserDTO {
  id: number;
  username: string;
  displayName: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface MemberDTO {
  userId: number;
  username: string;
  displayName: string;
  role: MemberRole;
  joinedAt: string;
  /** Highest message id this member's device confirmed receiving here, so the app can show "Delivered" after a reload. */
  lastDeliveredMessageId: number;
}

export interface MessageDTO {
  id: number;
  conversationId: number;
  senderId: number;
  sender: { id: number; username: string; displayName: string };
  content: string;
  clientMessageId: string | null;
  createdAt: string;
}

export interface ConversationDTO {
  id: number;
  type: ConversationType;
  /** Group name; null for direct chats. */
  name: string | null;
  createdById: number | null;
  createdAt: string;
  lastMessageAt: string | null;
  members: MemberDTO[];
}

export interface ConversationSummaryDTO extends ConversationDTO {
  lastMessage: MessageDTO | null;
  unreadCount: number;
}

// ---- Prisma "include" fragments so every query loads what the mappers need ----

export const senderSelect = { select: { id: true, username: true, displayName: true } } as const;

export const membersInclude = {
  members: {
    include: { user: { select: { id: true, username: true, displayName: true } } },
    orderBy: { joinedAt: "asc" },
  },
} as const;

// ---- Mappers ----

type UserRow = { id: number; username: string; displayName: string; createdAt: Date; lastSeenAt: Date | null };

export function toUserDTO(u: UserRow): UserDTO {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    createdAt: u.createdAt.toISOString(),
    lastSeenAt: u.lastSeenAt?.toISOString() ?? null,
  };
}

type MemberRow = {
  userId: number;
  role: MemberRole;
  joinedAt: Date;
  lastDeliveredMessageId: number;
  user: { id: number; username: string; displayName: string };
};

export function toMemberDTO(m: MemberRow): MemberDTO {
  return {
    userId: m.userId,
    username: m.user.username,
    displayName: m.user.displayName,
    role: m.role,
    joinedAt: m.joinedAt.toISOString(),
    lastDeliveredMessageId: m.lastDeliveredMessageId,
  };
}

type MessageRow = {
  id: number;
  conversationId: number;
  senderId: number;
  content: string;
  clientMessageId: string | null;
  createdAt: Date;
  sender: { id: number; username: string; displayName: string };
};

export function toMessageDTO(m: MessageRow): MessageDTO {
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    sender: m.sender,
    content: m.content,
    clientMessageId: m.clientMessageId,
    createdAt: m.createdAt.toISOString(),
  };
}

type ConversationRow = {
  id: number;
  type: ConversationType;
  name: string | null;
  createdById: number | null;
  createdAt: Date;
  lastMessageAt: Date | null;
  members: MemberRow[];
};

export function toConversationDTO(c: ConversationRow): ConversationDTO {
  return {
    id: c.id,
    type: c.type,
    name: c.name,
    createdById: c.createdById,
    createdAt: c.createdAt.toISOString(),
    lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
    members: c.members.map(toMemberDTO),
  };
}
