import { randomUUID } from "node:crypto";
import { NotMemberError, type MessageStore, type SaveResult, type StoredMessage } from "./types.js";

/**
 * In-memory MessageStore: lets the protocols run and be tested before Person 4's
 * database is connected. It follows the same rules as the database version:
 * messages get increasing seq numbers, a repeated (sender, id) is not stored
 * twice, and only members can send to or read a conversation.
 *
 * Known limit: everything is lost when the server restarts. Person 4's
 * PostgreSQL store removes that limit.
 */
export class MemoryStore implements MessageStore {
  private readonly conversations = new Map<number, Set<number>>();
  private readonly log: StoredMessage[] = []; // log[i].seq === i + 1
  private readonly byClientId = new Map<string, StoredMessage>(); // `${senderId}:${id}`
  private readonly deliveredUpTo = new Map<string, number>(); // `${conversationId}:${userId}`
  /** New on every start: this log is gone when the server restarts. */
  private readonly id = randomUUID();

  /** Creates a conversation (direct chat or group) and returns its id. */
  createConversation(memberIds: number[]): number {
    const id = this.conversations.size + 1;
    this.conversations.set(id, new Set(memberIds));
    return id;
  }

  /**
   * Development data until Person 4's database is connected: a direct chat for
   * every pair of users 1..userCount, then one group with all of them.
   * Returns the conversations so the server can print them.
   */
  seedDev(userCount = 4): { id: number; members: number[] }[] {
    const created: { id: number; members: number[] }[] = [];
    for (let a = 1; a <= userCount; a++) {
      for (let b = a + 1; b <= userCount; b++) created.push({ id: this.createConversation([a, b]), members: [a, b] });
    }
    const all = Array.from({ length: userCount }, (_, i) => i + 1);
    created.push({ id: this.createConversation(all), members: all });
    return created;
  }

  /** Highest seq stored so far (0 if none). */
  get lastSeq(): number {
    return this.log.length;
  }

  async latestSeq(): Promise<number> {
    return this.lastSeq;
  }

  async logId(): Promise<string> {
    return this.id;
  }

  deliveredSeq(userId: number, conversationId: number): number {
    return this.deliveredUpTo.get(`${conversationId}:${userId}`) ?? 0;
  }

  private members(conversationId: number, userId: number): Set<number> {
    const members = this.conversations.get(conversationId);
    if (!members?.has(userId)) throw new NotMemberError(conversationId);
    return members;
  }

  async save(input: { senderId: number; conversationId: number; id: string; text: string }): Promise<SaveResult> {
    const members = this.members(input.conversationId, input.senderId);
    const key = `${input.senderId}:${input.id}`;
    const existing = this.byClientId.get(key);
    if (existing) return { message: existing, memberIds: [...members], duplicate: true };

    const message: StoredMessage = {
      seq: this.log.length + 1,
      id: input.id,
      conversationId: input.conversationId,
      from: input.senderId,
      text: input.text,
      ts: Date.now(),
    };
    this.log.push(message);
    this.byClientId.set(key, message);
    return { message, memberIds: [...members], duplicate: false };
  }

  async missedSince(userId: number, since: number, limit: number) {
    const messages: StoredMessage[] = [];
    for (let i = since; i < this.log.length; i++) {
      const m = this.log[i]!;
      if (!this.conversations.get(m.conversationId)?.has(userId)) continue;
      if (messages.length === limit) return { messages, hasMore: true };
      messages.push(m);
    }
    return { messages, hasMore: false };
  }

  async markDelivered(userId: number, conversationId: number, seq: number): Promise<number[]> {
    const members = this.members(conversationId, userId);
    const key = `${conversationId}:${userId}`;
    // Cumulative and only ever forward, like a TCP acknowledgement number.
    if (seq > (this.deliveredUpTo.get(key) ?? 0)) this.deliveredUpTo.set(key, seq);
    return [...members];
  }
}
