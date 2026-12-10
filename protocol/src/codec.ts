import type { ProtocolMessage, ProtocolName } from "./message.js";

/** One WebSocket frame: a string is a text frame, bytes are a binary frame. */
export type Frame = string | Uint8Array;

/**
 * One application-layer protocol: how a ProtocolMessage becomes a frame
 * (serialization) and how a frame becomes a ProtocolMessage again
 * (deserialization). The JSON protocol and the custom binary protocol both
 * implement this, so the server and the app can use either without knowing which.
 */
export interface Codec {
  readonly name: ProtocolName;
  /** ProtocolMessage -> frame. JSON gives a string (text frame), custom gives bytes (binary frame). */
  encode(message: ProtocolMessage): Frame;
  /** Frame -> ProtocolMessage. Throws ProtocolError if the frame is not a valid message. */
  decode(frame: Frame): ProtocolMessage;
}

const utf8Encoder = new TextEncoder();

/**
 * How many bytes `message` takes on the wire in this protocol: the payload of
 * the WebSocket frame. A JSON text frame is sent as UTF-8, so its size is the
 * UTF-8 byte length, not the character count.
 *
 * The WebSocket frame header is NOT counted, and it is not always the same for
 * both protocols: it is 2 bytes for a payload of up to 125 bytes, 4 bytes up to
 * 65535, 10 bytes above that, plus a 4-byte mask on every client-to-server
 * frame. A typical JSON chat (over 125 bytes) gets a 4-byte header where the
 * same custom chat (about 50 bytes) gets 2, so the real gap per message is a
 * little larger than frameSize alone shows. `webSocketHeaderSize` gives it.
 * Used by the protocol comparison and the benchmarks.
 */
export function frameSize(codec: Codec, message: ProtocolMessage): number {
  const frame = codec.encode(message);
  return typeof frame === "string" ? utf8Encoder.encode(frame).length : frame.byteLength;
}

/**
 * Size of the WebSocket frame header (RFC 6455) in front of a payload of this
 * many bytes. `masked` is true for client-to-server frames, which carry a 4-byte mask.
 */
export function webSocketHeaderSize(payloadBytes: number, masked: boolean): number {
  const base = payloadBytes <= 125 ? 2 : payloadBytes <= 0xffff ? 4 : 10;
  return base + (masked ? 4 : 0);
}
