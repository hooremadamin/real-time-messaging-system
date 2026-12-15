/**
 * What the protocol layer needs from storage and login (Person 2 ↔ Person 4).
 *
 * The message handler only talks to these two interfaces. Today they are
 * implemented in memory (memoryStore.ts, devAuthenticator.ts) so the protocols
 * can be built and tested on their own. Person 4's PostgreSQL services plug in
 * behind the same interfaces, through a small adapter:
 *
 *   MessageStore.save           -> messageService.sendMessage (clientMessageId = our message id)
 *   MessageStore.missedSince    -> messageService.getMissedMessages(userId, { since, limit })
 *   MessageStore.markDelivered  -> messageService.acknowledgeDelivery + conversationService.getMemberIds
 *   MessageStore.latestSeq      -> highest message id (prisma.message.aggregate({ _max: { id: true } }), 0 if none)
 *   MessageStore.logId          -> a UUID saved once in a one-row table when the database is created
 *   Authenticator.verify        -> verifyToken
 */

/** A chat message once the server has accepted and stored it. */
export interface StoredMessage {
  /** Place in the server's log: increases with every stored message, across all conversations (Person 4's message id). */
  seq: number;
  /** The id the sending client gave the message (UUID); Person 4's `clientMessageId`. */
  id: string;
  conversationId: number;
  /** Sender's user id. */
  from: number;
  text: string;
  /** When the server stored it, ms since 1970. */
  ts: number;
}

export interface SaveResult {
  message: StoredMessage;
  /** Every member of the conversation, the sender included (their other devices need it too). */
  memberIds: number[];
  /** True when this message id was already stored (a retry): it must not be sent to anyone again. */
  duplicate: boolean;
}

export interface MessageStore {
  /**
   * Stores a chat message. Idempotent: saving the same (sender, id) twice
   * returns the stored copy with duplicate = true.
   * Throws NotMemberError if the sender is not in the conversation.
   */
  save(input: { senderId: number; conversationId: number; id: string; text: string }): Promise<SaveResult>;

  /** Messages with seq > since in all of the user's conversations, oldest first, at most `limit`. */
  missedSince(userId: number, since: number, limit: number): Promise<{ messages: StoredMessage[]; hasMore: boolean }>;

  /**
   * Records that the user has every message of the conversation up to `seq`.
   * Returns the conversation's members, to tell them.
   * Throws NotMemberError if the user is not in the conversation.
   */
  markDelivered(userId: number, conversationId: number, seq: number): Promise<number[]>;

  /**
   * Highest seq stored overall, in any conversation (0 if none). Lets the
   * offline sync notice a client whose `since` is ahead of the log, which
   * happens when the server's storage was reset.
   */
  latestSeq(): Promise<number>;

  /**
   * Identifies this message log: a UUID made when the log was created, the same
   * for as long as the log lives, and new when it is replaced (new database,
   * in-memory server restarted). Sent in hello_ok so a phone can tell that its
   * saved `since` belongs to an older log, whatever the new log's seqs are.
   */
  logId(): Promise<string>;
}

export interface Authenticator {
  /** Returns the user id the login token belongs to. Throws UnauthorizedError if the token is not valid. */
  verify(token: string): Promise<number>;
  /** Optional: the user's name, for the server dashboard (e.g. read from the token at verify). */
  nameOf?(userId: number): string | undefined;
}

export class NotMemberError extends Error {
  constructor(conversationId: number) {
    super(`you are not a member of conversation ${conversationId}`);
    this.name = "NotMemberError";
  }
}

export class UnauthorizedError extends Error {
  constructor(reason = "invalid login token") {
    super(reason);
    this.name = "UnauthorizedError";
  }
}
