/**
 * Delivery statistics for the dashboard: what the reliability rules are doing.
 *
 *  - chatMessagesStored: chat messages saved since the server started (pings,
 *    acks and receipts are not counted, unlike the frame counters in metrics.ts).
 *  - duplicatesIgnored: re-sent messages (same id, e.g. the ack was lost) that
 *    were acked again but not stored or forwarded a second time.
 *  - waitingForDelivery: stored messages that at least one recipient's phone has
 *    not confirmed yet (no `delivered` receipt). It goes up while a phone is in
 *    airplane mode and back to 0 when the phone reconnects and syncs.
 *
 * Known limit: kept in memory, so it starts at 0 after a server restart even if
 * some recipients are still behind (their messages are safe in the database and
 * still arrive with the sync).
 */

/** Cap on tracked messages, so a recipient who never comes back cannot grow this forever. */
const MAX_TRACKED = 10_000;

export interface DeliverySnapshot {
  chatMessagesStored: number;
  duplicatesIgnored: number;
  /** Messages still waiting for at least one recipient's receipt. */
  waitingForDelivery: number;
  /** (message, recipient) pairs still waiting: 1 group message to 3 offline members = 3. */
  waitingReceipts: number;
}

export class DeliveryStats {
  private stored = 0;
  private duplicates = 0;
  /** conversation id -> (seq -> recipients who have not confirmed it yet). */
  private readonly waiting = new Map<number, Map<number, Set<number>>>();
  private tracked = 0;

  /** A new chat message was stored; `recipients` are the members other than the sender. */
  recordStored(conversationId: number, seq: number, recipients: readonly number[]): void {
    this.stored++;
    if (recipients.length === 0) return;
    if (this.tracked >= MAX_TRACKED) this.dropOldest();
    let byConversation = this.waiting.get(conversationId);
    if (!byConversation) this.waiting.set(conversationId, (byConversation = new Map()));
    byConversation.set(seq, new Set(recipients));
    this.tracked++;
  }

  recordDuplicate(): void {
    this.duplicates++;
  }

  /** A receipt: `userId` has every message of the conversation up to `seq`. */
  recordDelivered(conversationId: number, seq: number, userId: number): void {
    const byConversation = this.waiting.get(conversationId);
    if (!byConversation) return;
    for (const [messageSeq, recipients] of byConversation) {
      if (messageSeq > seq) continue;
      recipients.delete(userId);
      if (recipients.size === 0) {
        byConversation.delete(messageSeq);
        this.tracked--;
      }
    }
    if (byConversation.size === 0) this.waiting.delete(conversationId);
  }

  snapshot(): DeliverySnapshot {
    let receipts = 0;
    for (const byConversation of this.waiting.values()) for (const recipients of byConversation.values()) receipts += recipients.size;
    return {
      chatMessagesStored: this.stored,
      duplicatesIgnored: this.duplicates,
      waitingForDelivery: this.tracked,
      waitingReceipts: receipts,
    };
  }

  private dropOldest(): void {
    let oldest: { conversationId: number; seq: number } | undefined;
    for (const [conversationId, byConversation] of this.waiting) {
      for (const seq of byConversation.keys()) if (!oldest || seq < oldest.seq) oldest = { conversationId, seq };
    }
    if (!oldest) return;
    const byConversation = this.waiting.get(oldest.conversationId)!;
    byConversation.delete(oldest.seq);
    if (byConversation.size === 0) this.waiting.delete(oldest.conversationId);
    this.tracked--;
  }
}
