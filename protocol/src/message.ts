/**
 * The shared message model (Person 2). Used by the server AND the phone app,
 * so it only uses features both have (no Node-only modules).
 *
 * Both application-layer protocols carry exactly these messages. A protocol
 * (codec) only decides how a ProtocolMessage is turned into bytes on the wire
 * and back; the rest of the server works with these objects and never with raw
 * frames. That is what lets the JSON protocol and the custom binary protocol
 * run side by side on the same server.
 *
 * Every message is split into
 *   - a HEADER, the same for all types: version, type, message id, timestamp;
 *   - a BODY, which depends on the type.
 * This is the encapsulation the protocol adds on top of the WebSocket frame.
 *
 * Users and conversations are identified by the numeric ids of Person 4's
 * database. A conversation is either a direct chat (2 members) or a group.
 */

export const PROTOCOL_VERSION = 1;

/** Longest chat text accepted, in characters. The transport separately caps a whole frame at 1 MiB. */
export const MAX_TEXT_LENGTH = 10_000;
/** Longest login token accepted, in characters (a JWT is a few hundred). */
export const MAX_TOKEN_LENGTH = 4_096;
/** Largest user id, conversation id or sequence number: they travel as 32-bit unsigned integers. */
export const MAX_U32 = 0xffff_ffff;

export const PROTOCOL_NAMES = ["json", "custom"] as const;
export type ProtocolName = (typeof PROTOCOL_NAMES)[number];

/**
 * The order matters: the custom protocol sends a type as its position in this list, plus 1:
 *   1 hello, 2 hello_ok, 3 chat, 4 ack, 5 error, 6 delivered, 7 sync_done, 8 ping, 9 pong.
 * New types go at the end, so the codes of the existing ones never change.
 */
export const MESSAGE_TYPES = ["hello", "hello_ok", "chat", "ack", "error", "delivered", "sync_done", "ping", "pong"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

/**
 * The order matters: the custom protocol sends a code as its position in this list. New codes go at the end.
 *   0 MALFORMED, 1 INVALID, 2 UNSUPPORTED_VERSION, 3 UNEXPECTED_TYPE, 4 NOT_IDENTIFIED,
 *   5 INTERNAL, 6 WRONG_PROTOCOL, 7 UNAUTHORIZED, 8 NOT_MEMBER
 */
export const ERROR_CODES = [
  "MALFORMED", //          could not be decoded at all (bad JSON, truncated binary frame)
  "INVALID", //            decoded, but a field is missing or has the wrong type/format
  "UNSUPPORTED_VERSION",
  "UNEXPECTED_TYPE", //     a client sent a type only the server may send
  "NOT_IDENTIFIED", //      chat or delivered sent before a successful hello
  "INTERNAL",
  "WRONG_PROTOCOL", //      a frame in the other protocol than the one this connection chose in its hello
  "UNAUTHORIZED", //        the login token in hello is missing, expired or forged
  "NOT_MEMBER", //          the user is not a member of that conversation
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Header fields carried by every message. */
export interface Header {
  /** Protocol version, so future changes can be detected instead of misread. */
  v: number;
  type: MessageType;
  /**
   * Unique id of THIS message (a UUID). For a chat message the sending client
   * generates it and reuses it on every retry, so it identifies duplicates; it is
   * stored as Person 4's `clientMessageId`.
   */
  id: string;
  /** When the message was created, in milliseconds since 1970 (Date.now()). */
  ts: number;
}

/**
 * Client → server, first message on every (re)connection.
 * `token` is the JWT from Person 4's login. `since` is the highest `seq` this
 * device already has (0 if none): the server replies with hello_ok, then every
 * missed chat message with a higher seq, then sync_done.
 */
export interface HelloMessage extends Header {
  type: "hello";
  token: string;
  since: number;
}

/** Server → client: login accepted. */
export interface HelloOkMessage extends Header {
  type: "hello_ok";
  userId: number;
  protocol: ProtocolName;
  /**
   * Identifies the server's message log (a UUID). It stays the same as long as
   * the log does and changes when the log is replaced (new database, in-memory
   * server restarted). A client that sees a different logId than last time knows
   * its saved `since` belongs to another log and must sync again from 0.
   */
  logId: string;
}

/**
 * A chat message to a conversation.
 * Client → server: conversationId and text only.
 * Server → client: also `seq` (the message's place in the server's log, from the
 * database) and `from` (the sender's user id). Both are set by the SERVER;
 * whatever a client puts there is ignored, so nobody can send in someone else's name.
 */
export interface ChatMessage extends Header {
  type: "chat";
  conversationId: number;
  text: string;
  seq?: number;
  from?: number;
}

/**
 * Server → sender: the chat message with id `ackId` is stored with sequence
 * number `seq`. From now on it cannot be lost: every member gets it, live or
 * when they reconnect. The sender stops retrying when it gets this.
 */
export interface AckMessage extends Header {
  type: "ack";
  ackId: string;
  seq: number;
}

/** Server → client: something was wrong with a message. `refId` is the id of the message at fault, if it could be read. */
export interface ErrorMessage extends Header {
  type: "error";
  code: ErrorCode;
  reason: string;
  refId?: string;
}

/**
 * Delivery receipt, cumulative like a TCP ACK: "I have every message of this
 * conversation up to and including `seq`".
 * Client → server: sent by the receiving device.
 * Server → client: passed on to the other members, with `by` = the user who
 * received them, so the sender's app can show "delivered".
 */
export interface DeliveredMessage extends Header {
  type: "delivered";
  conversationId: number;
  seq: number;
  by?: number;
}

/**
 * Server → client: the missed messages announced by hello have all been sent.
 * `seq` is the highest seq sent in the sync (or the `since` of the hello if none).
 */
export interface SyncDoneMessage extends Header {
  type: "sync_done";
  seq: number;
}

/**
 * Client → server: "are you still there?" A keepalive, allowed at any time, even
 * before hello. Header only, no body. The server answers at once with a pong.
 */
export interface PingMessage extends Header {
  type: "ping";
}

/** Server → client: the answer to the ping whose id is `pingId`. The round trip gives the latency. */
export interface PongMessage extends Header {
  type: "pong";
  pingId: string;
}

export type ProtocolMessage =
  | HelloMessage
  | HelloOkMessage
  | ChatMessage
  | AckMessage
  | ErrorMessage
  | DeliveredMessage
  | SyncDoneMessage
  | PingMessage
  | PongMessage;

/** Message types only the server may send. */
export const SERVER_ONLY_TYPES: readonly MessageType[] = ["hello_ok", "ack", "error", "sync_done", "pong"];

/** Thrown when bytes or an object are not a valid protocol message. */
export class ProtocolError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    /** The id of the offending message, when it could be read, so the error can point at it. */
    readonly refId?: string,
  ) {
    super(message);
    this.name = "ProtocolError";
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_RE.test(value);

/**
 * A new message id: a random (version 4) UUID.
 * Built from crypto.getRandomValues because crypto.randomUUID only exists in
 * "secure contexts", and phones open the app over plain http://<laptop-IP>.
 */
export function newMessageId(): string {
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; // version 4
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const header = <T extends MessageType>(type: T) => ({ v: PROTOCOL_VERSION, type, id: newMessageId(), ts: Date.now() });

/** Builders, so no part of the code writes message objects by hand. */
export const build = {
  hello: (token: string, since = 0): HelloMessage => ({ ...header("hello"), token, since }),
  helloOk: (userId: number, protocol: ProtocolName, logId: string): HelloOkMessage => ({ ...header("hello_ok"), userId, protocol, logId }),
  /** A chat message as a client sends it. */
  chat: (conversationId: number, text: string, id: string = newMessageId()): ChatMessage => ({
    ...header("chat"),
    id,
    conversationId,
    text,
  }),
  /** A stored chat message as the server sends it out: keeps the sender's id, adds seq and from. */
  storedChat: (m: { id: string; ts: number; conversationId: number; seq: number; from: number; text: string }): ChatMessage => ({
    v: PROTOCOL_VERSION,
    type: "chat",
    id: m.id,
    ts: m.ts,
    conversationId: m.conversationId,
    text: m.text,
    seq: m.seq,
    from: m.from,
  }),
  ack: (ackId: string, seq: number): AckMessage => ({ ...header("ack"), ackId, seq }),
  error: (code: ErrorCode, reason: string, refId?: string): ErrorMessage => ({
    ...header("error"),
    code,
    reason,
    ...(refId ? { refId } : {}),
  }),
  delivered: (conversationId: number, seq: number, by?: number): DeliveredMessage => ({
    ...header("delivered"),
    conversationId,
    seq,
    ...(by !== undefined ? { by } : {}),
  }),
  syncDone: (seq: number): SyncDoneMessage => ({ ...header("sync_done"), seq }),
  ping: (): PingMessage => header("ping"),
  /** The answer to a ping: `pingId` is the id of that ping. */
  pong: (pingId: string): PongMessage => ({ ...header("pong"), pingId }),
};

// ---------------------------------------------------------------------------
// Validation: both codecs decode into a plain object and then call validate(),
// so the two protocols accept and reject exactly the same messages.
// ---------------------------------------------------------------------------

/**
 * True if the string has no lone UTF-16 surrogate (half of an emoji's pair).
 * UTF-8 cannot carry one: the custom protocol would turn it into U+FFFD while
 * JSON keeps it as "\ud800", so the two protocols would deliver different
 * text. Refusing such strings keeps them carrying exactly the same thing.
 * (A loop, not String.isWellFormed or a lookbehind regex, which older phones lack.)
 */
export function isWellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0xd800 || c > 0xdfff) continue;
    const next = s.charCodeAt(i + 1); // NaN past the end
    if (c <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) i++; // a proper pair
    else return false;
  }
  return true;
}

/** Checks that `value` is a well-formed message and returns it with only the known fields. */
export function validate(value: unknown): ProtocolMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ProtocolError("INVALID", "message must be an object");
  }
  const obj = value as Record<string, unknown>;
  // UUIDs are kept in lower case, so the same id written in upper case by one client
  // still matches (the binary protocol cannot keep the case anyway).
  const refId = isUuid(obj.id) ? obj.id.toLowerCase() : undefined;
  const fail = (reason: string): never => {
    throw new ProtocolError("INVALID", reason, refId);
  };

  if (obj.v !== PROTOCOL_VERSION) {
    throw new ProtocolError("UNSUPPORTED_VERSION", `expected protocol version ${PROTOCOL_VERSION}`, refId);
  }
  if (typeof obj.type !== "string" || !(MESSAGE_TYPES as readonly string[]).includes(obj.type)) {
    fail("unknown message type");
  }
  if (!refId) fail('"id" must be a UUID');
  if (!Number.isSafeInteger(obj.ts) || (obj.ts as number) < 0) fail('"ts" must be a timestamp in milliseconds');

  const head = { v: PROTOCOL_VERSION, id: refId as string, ts: obj.ts as number };

  /** A whole number that fits in 32 bits, at least `min`. */
  const u32 = (name: string, min: number): number => {
    const n = obj[name];
    if (!Number.isSafeInteger(n) || (n as number) < min || (n as number) > MAX_U32) {
      fail(`"${name}" must be a whole number from ${min} to ${MAX_U32}`);
    }
    return n as number;
  };
  const uuid = (name: string): string => {
    if (!isUuid(obj[name])) fail(`"${name}" must be a UUID`);
    return (obj[name] as string).toLowerCase();
  };
  const text = (name: string, max: number): string => {
    const s = obj[name];
    if (typeof s !== "string") fail(`"${name}" must be a string`);
    if ((s as string).length > max) fail(`"${name}" is longer than ${max} characters`);
    if (!isWellFormed(s as string)) fail(`"${name}" contains a lone UTF-16 surrogate, which UTF-8 cannot carry`);
    return s as string;
  };

  switch (obj.type as MessageType) {
    case "hello": {
      const token = text("token", MAX_TOKEN_LENGTH);
      if (token.length === 0) fail('"token" must not be empty');
      return { ...head, type: "hello", token, since: u32("since", 0) };
    }

    case "hello_ok":
      if (!(PROTOCOL_NAMES as readonly unknown[]).includes(obj.protocol)) fail('"protocol" must be "json" or "custom"');
      return { ...head, type: "hello_ok", userId: u32("userId", 1), protocol: obj.protocol as ProtocolName, logId: uuid("logId") };

    case "chat": {
      const chat: ChatMessage = {
        ...head,
        type: "chat",
        conversationId: u32("conversationId", 1),
        text: text("text", MAX_TEXT_LENGTH),
      };
      // seq and from are added together by the server; a message has both or neither.
      if ((obj.seq === undefined) !== (obj.from === undefined)) fail('"seq" and "from" must be given together');
      if (obj.seq !== undefined) {
        chat.seq = u32("seq", 1);
        chat.from = u32("from", 1);
      }
      return chat;
    }

    case "ack":
      return { ...head, type: "ack", ackId: uuid("ackId"), seq: u32("seq", 1) };

    case "error": {
      if (typeof obj.code !== "string" || !(ERROR_CODES as readonly string[]).includes(obj.code)) fail("unknown error code");
      const err: ErrorMessage = { ...head, type: "error", code: obj.code as ErrorCode, reason: text("reason", MAX_TEXT_LENGTH) };
      if (obj.refId !== undefined) err.refId = uuid("refId");
      return err;
    }

    case "delivered": {
      const d: DeliveredMessage = { ...head, type: "delivered", conversationId: u32("conversationId", 1), seq: u32("seq", 1) };
      if (obj.by !== undefined) d.by = u32("by", 1);
      return d;
    }

    case "sync_done":
      return { ...head, type: "sync_done", seq: u32("seq", 0) };

    case "ping":
      return { ...head, type: "ping" };

    case "pong":
      return { ...head, type: "pong", pingId: uuid("pingId") };
  }
}
