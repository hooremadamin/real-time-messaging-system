import type { Payload } from "../connections/connectionManager.js";
import type { Codec } from "./codec.js";
import {
  ERROR_CODES,
  MESSAGE_TYPES,
  PROTOCOL_NAMES,
  PROTOCOL_VERSION,
  ProtocolError,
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
 *     hello_ok   userId u32, protocol u8 (0 json, 1 custom)
 *     chat       conversationId u32, [seq u32, from u32 if flags bit 0], text str16
 *     ack        ackId 16 bytes, seq u32
 *     error      code u8, [refId 16 bytes if flags bit 0], reason str16
 *     delivered  conversationId u32, seq u32, [by u32 if flags bit 0]
 *     sync_done  seq u32
 *
 * Field names never travel: their position says what they are. The UUID takes
 * 16 bytes instead of 36 characters and the timestamp 8 bytes instead of 13
 * digits. The WebSocket frame already marks where a message ends, so no total
 * length is needed.
 */

/** Wire numbers of the message types: 1 hello, 2 hello_ok, 3 chat, 4 ack, 5 error, 6 delivered, 7 sync_done. */
const TYPE_CODE = Object.fromEntries(MESSAGE_TYPES.map((t, i) => [t, i + 1])) as Record<MessageType, number>;
const typeFromCode = (code: number): MessageType | undefined => MESSAGE_TYPES[code - 1];

/** flags bit 0: the optional part of this type is present (chat: `seq` + `from`, error: `refId`, delivered: `by`). */
const FLAG_OPTIONAL = 0x01;

export const HEADER_BYTES = 27;

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

class Writer {
  private readonly parts: Buffer[] = [];

  u8(n: number) {
    this.parts.push(Buffer.of(n));
  }
  u16(n: number) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(n);
    this.parts.push(b);
  }
  u32(n: number) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    this.parts.push(b);
  }
  u64(n: number) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(n));
    this.parts.push(b);
  }
  uuid(id: string) {
    const b = Buffer.from(id.replace(/-/g, ""), "hex");
    if (b.length !== 16) throw new RangeError(`not a UUID: ${id}`);
    this.parts.push(b);
  }
  str16(s: string) {
    const b = Buffer.from(s, "utf8");
    if (b.length > 0xffff) throw new RangeError("string longer than 65535 bytes");
    this.u16(b.length);
    this.parts.push(b);
  }
  toBuffer(): Buffer {
    return Buffer.concat(this.parts);
  }
}

function encode(m: ProtocolMessage): Buffer {
  const w = new Writer();
  const hasOptional =
    (m.type === "chat" && m.seq !== undefined && m.from !== undefined) ||
    (m.type === "error" && m.refId !== undefined) ||
    (m.type === "delivered" && m.by !== undefined);

  w.u8(m.v);
  w.u8(TYPE_CODE[m.type]);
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
      w.u8(PROTOCOL_NAMES.indexOf(m.protocol));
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
      w.u8(ERROR_CODES.indexOf(m.code));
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
  }
  return w.toBuffer();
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
  /** Id of the message being read, once known, so errors can point at it. */
  refId?: string;

  constructor(private readonly buf: Buffer) {}

  private malformed(reason: string): never {
    throw new ProtocolError("MALFORMED", reason, this.refId);
  }
  private take(n: number): Buffer {
    if (this.offset + n > this.buf.length) this.malformed("frame is truncated");
    const slice = this.buf.subarray(this.offset, this.offset + n);
    this.offset += n;
    return slice;
  }
  u8(): number {
    return this.take(1).readUInt8(0);
  }
  u16(): number {
    return this.take(2).readUInt16BE(0);
  }
  u32(): number {
    return this.take(4).readUInt32BE(0);
  }
  u64(): number {
    const n = this.take(8).readBigUInt64BE(0);
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) this.malformed("timestamp out of range");
    return Number(n);
  }
  uuid(): string {
    const hex = this.take(16).toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  private text(length: number): string {
    try {
      return utf8.decode(this.take(length));
    } catch (error) {
      if (error instanceof ProtocolError) throw error;
      return this.malformed("text is not valid UTF-8");
    }
  }
  str16(): string {
    return this.text(this.u16());
  }
  end() {
    if (this.offset !== this.buf.length) this.malformed("unexpected bytes after the end of the message");
  }
}

function decode(payload: Payload): ProtocolMessage {
  if (typeof payload === "string") {
    throw new ProtocolError("MALFORMED", "the custom protocol uses binary frames, but a text frame arrived");
  }
  const r = new Reader(payload);

  const v = r.u8();
  if (v !== PROTOCOL_VERSION) throw new ProtocolError("UNSUPPORTED_VERSION", `expected protocol version ${PROTOCOL_VERSION}`);
  const type = typeFromCode(r.u8());
  if (!type) throw new ProtocolError("INVALID", "unknown message type");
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
  }
  r.end();
  return validate(obj);
}

export const customCodec: Codec = { name: "custom", encode, decode };
