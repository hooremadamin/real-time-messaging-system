/**
 * Person 4's PostgreSQL database and JWT login, plugged in behind the
 * MessageStore / Authenticator interfaces the protocol handler uses (types.ts).
 *
 * This file is only loaded when a database is configured (see server.ts):
 * importing Person 4's code reads and checks DATABASE_URL and JWT_SECRET at once.
 *
 * Mapping (Person 2's protocol -> Person 4's services):
 *   chat message id (UUID)   -> messages.client_message_id (unique per sender: duplicates are refused)
 *   seq                      -> messages.id (global, increasing)
 *   save                     -> sendMessage
 *   missedSince              -> getMissedMessages(userId, { since })
 *   markDelivered            -> acknowledgeDelivery + getMemberIds
 *   verify (login token)     -> verifyToken (the JWT from /api/auth/login)
 */
import { createHash } from "node:crypto";
import { createApp } from "../../../backend/src/app.js";
import { verifyToken } from "../../../backend/src/auth/jwt.js";
import { prisma } from "../../../backend/src/db/prisma.js";
import { assertMember, getMemberIds } from "../../../backend/src/services/conversation.service.js";
import type { MessageDTO } from "../../../backend/src/services/dto.js";
import { acknowledgeDelivery, getMissedMessages, sendMessage } from "../../../backend/src/services/message.service.js";
import { AppError } from "../../../backend/src/utils/errors.js";
import { NotMemberError, UnauthorizedError, type Authenticator, type MessageStore, type StoredMessage } from "./types.js";

/**
 * A message stored without a client id (sent through the HTTP API instead of the
 * socket) still needs a UUID in the protocol: one is made from its database id.
 */
const idFromSeq = (seq: number) => `00000000-0000-4000-8000-${seq.toString(16).padStart(12, "0")}`;

function toStored(m: MessageDTO): StoredMessage {
  return {
    seq: m.id,
    id: m.clientMessageId ?? idFromSeq(m.id),
    conversationId: m.conversationId,
    from: m.senderId,
    text: m.content,
    ts: new Date(m.createdAt).getTime(),
  };
}

/** Person 4's "not a member" (403) and "no such conversation" (404) both mean: you cannot post here. */
function rethrow(error: unknown, conversationId: number): never {
  if (error instanceof AppError && (error.status === 403 || error.status === 404)) throw new NotMemberError(conversationId);
  throw error;
}

/** Hex string -> UUID layout, marked as version 4 so the protocol's UUID check accepts it. */
function asUuid(hex: string): string {
  const h = hex.slice(0, 32).split("");
  h[12] = "4";
  h[16] = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  const s = h.join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

let cachedLogId: string | undefined;

export const postgresStore: MessageStore = {
  async save({ senderId, conversationId, id, text }) {
    try {
      const { message, recipientIds, duplicate } = await sendMessage({ senderId, conversationId, content: text, clientMessageId: id });
      return { message: toStored(message), memberIds: recipientIds, duplicate };
    } catch (error) {
      rethrow(error, conversationId);
    }
  },

  async missedSince(userId, since, limit) {
    const { messages, hasMore } = await getMissedMessages(userId, { since, limit });
    return { messages: messages.map(toStored), hasMore };
  },

  async markDelivered(userId, conversationId, seq) {
    try {
      await assertMember(conversationId, userId);
    } catch (error) {
      rethrow(error, conversationId);
    }
    await acknowledgeDelivery(userId, seq, conversationId);
    return getMemberIds(conversationId);
  },

  async latestSeq() {
    const { _max } = await prisma.message.aggregate({ _max: { id: true } });
    return _max.id ?? 0;
  },

  /**
   * The same for as long as this database's messages table lives. Resetting the
   * database (prisma migrate reset) creates a new table with a new internal id,
   * so phones see a new logId and forget their old `since`.
   */
  async logId() {
    if (cachedLogId) return cachedLogId;
    const [row] = await prisma.$queryRaw<{ db: string; oid: number }[]>`
      SELECT current_database() AS db, 'public.messages'::regclass::oid::int AS oid`;
    cachedLogId = asUuid(createHash("sha256").update(`${row!.db}:${row!.oid}`).digest("hex"));
    return cachedLogId;
  },
};

/** Usernames seen in valid tokens, so the dashboard can show names instead of ids. */
const usernames = new Map<number, string>();

export const jwtAuthenticator: Authenticator = {
  async verify(token) {
    let user;
    try {
      user = verifyToken(token);
    } catch {
      throw new UnauthorizedError("login token is invalid or expired");
    }
    usernames.set(user.userId, user.username);
    return user.userId;
  },
  nameOf: (userId) => usernames.get(userId),
};

/** Person 4's HTTP API (register, login, users, chats, groups, history) under /api. */
export const createApiApp = createApp;

export async function closeDatabase(): Promise<void> {
  await prisma.$disconnect();
}
