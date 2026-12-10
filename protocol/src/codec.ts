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
