import { randomUUID } from "node:crypto";

/**
 * The shared message model (Person 2).
 *
 * Both application-layer protocols carry exactly these messages. A protocol
 * (codec) only decides how a ProtocolMessage is turned into bytes on the wire
 * and back; the rest of the server works with these objects and never with raw
 * frames. That is what lets the JSON protocol and the custom binary protocol
 * run side by side on the same server.
 *
 * Every message is split into
 *   - a HEADER, the same for all types: version, type, message id, timestamp;
 *   - a BODY, which depends on the type (the text of a chat message, the id an
 *     ack refers to, ...).
 * This is the encapsulation the protocol adds on top of the WebSocket frame.
 */

export const PROTOCOL_VERSION = 1;

/** Longest chat text accepted, in characters. The transport separately caps a whole frame at 1 MiB. */
export const MAX_TEXT_LENGTH = 10_000;
/** Longest user id accepted, in characters. */
export const MAX_USER_ID_LENGTH = 64;

export const PROTOCOL_NAMES = ["json", "custom"] as const;
export type ProtocolName = (typeof PROTOCOL_NAMES)[number];

export const MESSAGE_TYPES = ["hello", "hello_ok", "chat", "ack", "error"] as const;
export type MessageType = (typeof MESSAGE_TYPES)[number];

export const ERROR_CODES = [
  "MALFORMED", //       could not be decoded at all (bad JSON, truncated binary frame)
  "INVALID", //         decoded, but a field is missing or has the wrong type/format
  "UNSUPPORTED_VERSION",
  "UNEXPECTED_TYPE", //  a client sent a type only the server may send
  "NOT_IDENTIFIED", //   chat sent before hello
  "INTERNAL",
  "WRONG_PROTOCOL", //   a frame in the other protocol than the one this connection chose in its hello
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

/** Header fields carried by every message. */
export interface Header {
  /** Protocol version, so future changes can be detected instead of misread. */
  v: number;
  type: MessageType;
  /**
   * Unique id of THIS message (a UUID). The client generates it for messages it
   * sends and reuses it on every retry, so it also identifies duplicates. It is
   * passed to the database as `clientMessageId` (Person 4).
   */
  id: string;
  /** When the sender created the message, in milliseconds since 1970 (Date.now()). */
  ts: number;
}

/** Client → server: "this connection belongs to userId". Replaced by a JWT check once Person 4's auth is wired in. */
export interface HelloMessage extends Header {
  type: "hello";
  userId: string;
}

/** Server → client: identification accepted. */
export interface HelloOkMessage extends Header {
  type: "hello_ok";
  userId: string;
  protocol: ProtocolName;
}

/**
 * A chat message. `to` is the recipient's user id. `from` is filled in by the
 * SERVER from the identified connection; whatever the client puts there is
 * ignored, so nobody can send in someone else's name.
 */
export interface ChatMessage extends Header {
  type: "chat";
  to: string;
  from?: string;
  text: string;
}

/** Server → sender: the message with id `ackId` was received and passed on. */
export interface AckMessage extends Header {
  type: "ack";
  ackId: string;
  /** How many of the recipient's connected devices it was sent to (0 = recipient offline). */
  delivered: number;
}

/** Server → client: something was wrong with a message. `refId` is the id of the message at fault, if it could be read. */
export interface ErrorMessage extends Header {
  type: "error";
  code: ErrorCode;
  reason: string;
  refId?: string;
}

export type ProtocolMessage = HelloMessage | HelloOkMessage | ChatMessage | AckMessage | ErrorMessage;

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

/** A new message id. */
export const newMessageId = (): string => randomUUID();

const header = <T extends MessageType>(type: T) => ({ v: PROTOCOL_VERSION, type, id: newMessageId(), ts: Date.now() });

/** Builders, so no part of the code writes message objects by hand. */
export const build = {
  hello: (userId: string): HelloMessage => ({ ...header("hello"), userId }),
  helloOk: (userId: string, protocol: ProtocolName): HelloOkMessage => ({ ...header("hello_ok"), userId, protocol }),
  chat: (to: string, text: string, id: string = newMessageId()): ChatMessage => ({ ...header("chat"), id, to, text }),
  ack: (ackId: string, delivered: number): AckMessage => ({ ...header("ack"), ackId, delivered }),
  error: (code: ErrorCode, reason: string, refId?: string): ErrorMessage => ({
    ...header("error"),
    code,
    reason,
    ...(refId ? { refId } : {}),
  }),
};

// ---------------------------------------------------------------------------
// Validation: both codecs decode into a plain object and then call validate(),
// so the two protocols accept and reject exactly the same messages.
// ---------------------------------------------------------------------------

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
  const userIdField = (name: string): string => {
    const s = obj[name];
    if (typeof s !== "string" || s.length === 0 || s.length > MAX_USER_ID_LENGTH) {
      fail(`"${name}" must be a user id of 1-${MAX_USER_ID_LENGTH} characters`);
    }
    return s as string;
  };

  switch (obj.type as MessageType) {
    case "hello":
      return { ...head, type: "hello", userId: userIdField("userId") };

    case "hello_ok":
      if (!(PROTOCOL_NAMES as readonly unknown[]).includes(obj.protocol)) fail('"protocol" must be "json" or "custom"');
      return { ...head, type: "hello_ok", userId: userIdField("userId"), protocol: obj.protocol as ProtocolName };

    case "chat": {
      if (typeof obj.text !== "string") fail('"text" must be a string');
      if ((obj.text as string).length > MAX_TEXT_LENGTH) fail(`"text" is longer than ${MAX_TEXT_LENGTH} characters`);
      const chat: ChatMessage = { ...head, type: "chat", to: userIdField("to"), text: obj.text as string };
      if (obj.from !== undefined) chat.from = userIdField("from");
      return chat;
    }

    case "ack":
      if (!isUuid(obj.ackId)) fail('"ackId" must be a UUID');
      if (!Number.isSafeInteger(obj.delivered) || (obj.delivered as number) < 0) {
        fail('"delivered" must be a whole number of 0 or more');
      }
      return { ...head, type: "ack", ackId: (obj.ackId as string).toLowerCase(), delivered: obj.delivered as number };

    case "error": {
      if (typeof obj.code !== "string" || !(ERROR_CODES as readonly string[]).includes(obj.code)) fail("unknown error code");
      if (typeof obj.reason !== "string") fail('"reason" must be a string');
      const err: ErrorMessage = { ...head, type: "error", code: obj.code as ErrorCode, reason: obj.reason as string };
      if (obj.refId !== undefined) {
        if (!isUuid(obj.refId)) fail('"refId" must be a UUID');
        err.refId = (obj.refId as string).toLowerCase();
      }
      return err;
    }
  }
}
