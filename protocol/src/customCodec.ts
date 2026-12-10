import type { Codec, Frame } from "./codec.js";
import {
  ERROR_CODES,
  MESSAGE_TYPES,
  PROTOCOL_NAMES,
  PROTOCOL_VERSION,
  ProtocolError,
  isWellFormed,
  validate,
  type MessageType,
  type ProtocolMessage,
} from "./message.js";

/**
 * Protocol 2: a custom binary format over WebSocket binary frames.
 *
 * One message = one binary frame. All numbers are big-endian (network byte order).
 *
 *   HEADER, 27 bytes, the same for every type
 *   ┌─────────┬──────┬───────┬──────────────────┬──────────────────┐
 *   │ version │ type │ flags │ id               │ ts               │
 *   │ u8      │ u8   │ u8    │ 16 bytes (UUID)  │ u64 (ms)         │
 *   └─────────┴──────┴───────┴──────────────────┴──────────────────┘
 *    0         1      2       3                  19              27
 *
 *   BODY, depends on the type (str16 = u16 byte length + UTF-8 bytes)
 *     hello      since u32, token str16
 *     hello_ok   userId u32, protocol u8 (0 json, 1 custom), logId 16 bytes
 *     chat       conversationId u32, [seq u32, from u32 if flags bit 0], text str16
 *     ack        ackId 16 bytes, seq u32
 *     error      code u8, [refId 16 bytes if flags bit 0], reason str16
 *     delivered  conversationId u32, seq u32, [by u32 if flags bit 0]
 *     sync_done  seq u32
 *     ping       (no body: the header alone, 27 bytes)
 *     pong       pingId 16 bytes
 *
 *   TYPE CODES (u8 at offset 1)
 *     1 hello, 2 hello_ok, 3 chat, 4 ack, 5 error, 6 delivered, 7 sync_done, 8 ping, 9 pong
 *
 *   ERROR CODES (the u8 `code` of an error body)
 *     0 MALFORMED            could not be decoded at all
 *     1 INVALID              decoded, but a field is missing or wrong
 *     2 UNSUPPORTED_VERSION  the version byte is not 1
 *     3 UNEXPECTED_TYPE      a client sent a type only the server may send
 *     4 NOT_IDENTIFIED       chat or delivered sent before a successful hello
 *     5 INTERNAL             the server failed (for example the database)
 *     6 WRONG_PROTOCOL       a frame in the other protocol than the connection chose
 *     7 UNAUTHORIZED         the login token is missing, expired or forged
 *     8 NOT_MEMBER           the user is not a member of that conversation
 *
 * Field names never travel: their position says what they are. The UUID takes
 * 16 bytes instead of 36 characters and the timestamp 8 bytes instead of 13
 * digits. The WebSocket frame already marks where a message ends, so no total
 * length is needed.
 */

/** Wire numbers of the message types: 1 hello, 2 hello_ok, 3 chat, 4 ack, 5 error, 6 delivered, 7 sync_done, 8 ping, 9 pong. */
const typeFromCode = (code: number): MessageType | undefined => MESSAGE_TYPES[code - 1];

/** flags bit 0: the optional part of this type is present (chat: `seq` + `from`, error: `refId`, delivered: `by`). */
const FLAG_OPTIONAL = 0x01;

export const HEADER_BYTES = 27;

/** Where the 16-byte message id sits in the header. */
const ID_OFFSET = 3;

/**
 * The wire number of `value` in an enum list (a type, error code or protocol
 * name). An unknown value is refused instead of being written as garbage
 * (indexOf gives -1, which a u8 would silently turn into 255).
 */
function enumCode(list: readonly string[], value: string, what: string, refId?: string): number {
  const i = list.indexOf(value);
  if (i < 0) throw new ProtocolError("INVALID", `unknown ${what} "${value}"`, refId);
  return i;
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

const utf8Encoder = new TextEncoder();

/** Writes big-endian numbers and strings into one growing byte array. */
class Writer {
  private bytes = new Uint8Array(64);
  private view = new DataView(this.bytes.buffer);
  private length = 0;

  /** Makes room for n more bytes and returns where they start. */
  private reserve(n: number): number {
    if (this.length + n > this.bytes.length) {
      const bigger = new Uint8Array(Math.max(this.bytes.length * 2, this.length + n));
      bigger.set(this.bytes.subarray(0, this.length));
      this.bytes = bigger;
      this.view = new DataView(bigger.buffer);
    }
    const at = this.length;
    this.length += n;
    return at;
  }
  u8(n: number) {
    this.view.setUint8(this.reserve(1), n);
  }
  u16(n: number) {
    this.view.setUint16(this.reserve(2), n); // DataView is big-endian unless told otherwise
  }
  u32(n: number) {
    this.view.setUint32(this.reserve(4), n);
  }
  u64(n: number) {
    this.view.setBigUint64(this.reserve(8), BigInt(n));
  }
  uuid(id: string) {
    const hex = id.replace(/-/g, "");
    if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new RangeError(`not a UUID: ${id}`);
    const at = this.reserve(16);
    for (let i = 0; i < 16; i++) this.bytes[at + i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  }
  str16(s: string) {
    // TextEncoder would quietly turn a lone surrogate into U+FFFD, while JSON keeps it:
    // refuse it, so both protocols always carry the same text.
    if (!isWellFormed(s)) throw new ProtocolError("INVALID", "text contains a lone UTF-16 surrogate, which UTF-8 cannot carry");
    const b = utf8Encoder.encode(s);
    if (b.length > 0xffff) throw new RangeError("string longer than 65535 bytes");
    this.u16(b.length);
    const at = this.reserve(b.length); // first: reserve() may swap in a bigger array
    this.bytes.set(b, at);
  }
  toBytes(): Uint8Array {
    return this.bytes.slice(0, this.length);
  }
}

function encode(m: ProtocolMessage): Uint8Array {
  const w = new Writer();
  const hasOptional =
    (m.type === "chat" && m.seq !== undefined && m.from !== undefined) ||
    (m.type === "error" && m.refId !== undefined) ||
    (m.type === "delivered" && m.by !== undefined);

  w.u8(m.v);
  w.u8(enumCode(MESSAGE_TYPES, m.type, "message type", m.id) + 1);
  w.u8(hasOptional ? FLAG_OPTIONAL : 0);
  w.uuid(m.id);
  w.u64(m.ts);

  switch (m.type) {
    case "hello":
      w.u32(m.since);
      w.str16(m.token);
      break;
    case "hello_ok":
      w.u32(m.userId);
      w.u8(enumCode(PROTOCOL_NAMES, m.protocol, "protocol", m.id));
      w.uuid(m.logId);
      break;
    case "chat":
      w.u32(m.conversationId);
      if (hasOptional) {
        w.u32(m.seq!);
        w.u32(m.from!);
      }
      w.str16(m.text);
      break;
    case "ack":
      w.uuid(m.ackId);
      w.u32(m.seq);
      break;
    case "error":
      w.u8(enumCode(ERROR_CODES, m.code, "error code", m.id));
      if (hasOptional) w.uuid(m.refId!);
      w.str16(m.reason);
      break;
    case "delivered":
      w.u32(m.conversationId);
      w.u32(m.seq);
      if (hasOptional) w.u32(m.by!);
      break;
    case "sync_done":
      w.u32(m.seq);
      break;
    case "ping":
      break; // header only
    case "pong":
      w.uuid(m.pingId);
      break;
  }
  return w.toBytes();
}

// ---------------------------------------------------------------------------
// Reading. Every read checks the frame is long enough, so a truncated or
// hostile frame becomes a ProtocolError, never a crash or an out-of-range read.
// ---------------------------------------------------------------------------

// fatal: invalid UTF-8 is an error, not silently replaced. ignoreBOM: a text that starts
// with U+FEFF keeps it, so the text arrives exactly as typed.
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

class Reader {
  private offset = 0;
  private readonly view: DataView;
  /** Id of the message being read, once known, so errors can point at it. */
  refId?: string;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private malformed(reason: string): never {
    throw new ProtocolError("MALFORMED", reason, this.refId);
  }
  /** Moves past n bytes and returns where they start; refuses to read past the end. */
  private take(n: number): number {
    if (this.offset + n > this.bytes.length) this.malformed("frame is truncated");
    const at = this.offset;
    this.offset += n;
    return at;
  }
  u8(): number {
    return this.view.getUint8(this.take(1));
  }
  u16(): number {
    return this.view.getUint16(this.take(2));
  }
  u32(): number {
    return this.view.getUint32(this.take(4));
  }
  u64(): number {
    const n = this.view.getBigUint64(this.take(8));
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) this.malformed("timestamp out of range");
    return Number(n);
  }
  uuid(): string {
    const at = this.take(16);
    const hex = Array.from(this.bytes.subarray(at, at + 16), (x) => x.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  private text(length: number): string {
    const at = this.take(length);
    try {
      return utf8.decode(this.bytes.subarray(at, at + length));
    } catch {
      return this.malformed("text is not valid UTF-8");
    }
  }
  str16(): string {
    return this.text(this.u16());
  }
  end() {
    if (this.offset !== this.bytes.length) this.malformed("unexpected bytes after the end of the message");
  }
}

/**
 * The message id of a frame that is being refused before its header was fully
 * read (unknown version or type), if the 16 id bytes are there, so the error
 * can still point at the message, as the JSON protocol does.
 */
function peekId(frame: Uint8Array): string | undefined {
  if (frame.length < ID_OFFSET + 16) return undefined;
  const r = new Reader(frame.subarray(ID_OFFSET, ID_OFFSET + 16));
  return r.uuid();
}

function decode(frame: Frame): ProtocolMessage {
  if (typeof frame === "string") {
    throw new ProtocolError("MALFORMED", "the custom protocol uses binary frames, but a text frame arrived");
  }
  const r = new Reader(frame);

  const v = r.u8();
  if (v !== PROTOCOL_VERSION) {
    throw new ProtocolError("UNSUPPORTED_VERSION", `expected protocol version ${PROTOCOL_VERSION}`, peekId(frame));
  }
  const type = typeFromCode(r.u8());
  if (!type) throw new ProtocolError("INVALID", "unknown message type", peekId(frame));
  const flags = r.u8();
  const id = r.uuid();
  r.refId = id;
  const ts = r.u64();

  const usesFlag = type === "chat" || type === "error" || type === "delivered";
  if (flags & ~FLAG_OPTIONAL || (!usesFlag && flags !== 0)) {
    throw new ProtocolError("MALFORMED", "unknown flags set", id);
  }
  const hasOptional = (flags & FLAG_OPTIONAL) !== 0;

  // Build a plain object, then let the shared validation check it exactly as for JSON.
  const obj: Record<string, unknown> = { v, type, id, ts };
  switch (type) {
    case "hello":
      obj.since = r.u32();
      obj.token = r.str16();
      break;
    case "hello_ok":
      obj.userId = r.u32();
      obj.protocol = PROTOCOL_NAMES[r.u8()];
      obj.logId = r.uuid();
      break;
    case "chat":
      obj.conversationId = r.u32();
      if (hasOptional) {
        obj.seq = r.u32();
        obj.from = r.u32();
      }
      obj.text = r.str16();
      break;
    case "ack":
      obj.ackId = r.uuid();
      obj.seq = r.u32();
      break;
    case "error":
      obj.code = ERROR_CODES[r.u8()];
      if (hasOptional) obj.refId = r.uuid();
      obj.reason = r.str16();
      break;
    case "delivered":
      obj.conversationId = r.u32();
      obj.seq = r.u32();
      if (hasOptional) obj.by = r.u32();
      break;
    case "sync_done":
      obj.seq = r.u32();
      break;
    case "ping":
      break; // header only
    case "pong":
      obj.pingId = r.uuid();
      break;
  }
  r.end();
  return validate(obj);
}

export const customCodec: Codec = { name: "custom", encode, decode };
