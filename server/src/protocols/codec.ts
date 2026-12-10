import type { Payload } from "../connections/connectionManager.js";
import type { ProtocolMessage, ProtocolName } from "./message.js";

/**
 * One application-layer protocol: how a ProtocolMessage becomes bytes on the
 * wire (serialization) and how bytes become a ProtocolMessage again
 * (deserialization). The JSON protocol and the custom binary protocol both
 * implement this, so the server can use either without knowing which.
 */
export interface Codec {
  readonly name: ProtocolName;
  /** ProtocolMessage -> frame. A string is sent as a WebSocket text frame, a Buffer as a binary frame. */
  encode(message: ProtocolMessage): Payload;
  /** Frame -> ProtocolMessage. Throws ProtocolError if the frame is not a valid message. */
  decode(payload: Payload): ProtocolMessage;
}
