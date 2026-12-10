import type { Codec, Frame } from "./codec.js";
import { ProtocolError, validate, type ProtocolMessage } from "./message.js";

/**
 * Protocol 1: JSON over WebSocket text frames.
 *
 * One message = one text frame holding one JSON object. The header fields come
 * first, then the body fields:
 *
 *   {"v":1,"type":"chat","id":"<uuid>","ts":1765400000000,"conversationId":7,"text":"hi"}
 *
 * Easy to read and debug, and every browser can produce it with JSON.stringify,
 * but field names and numbers are repeated as text in every message, so it is
 * larger than the custom binary protocol.
 */
export const jsonCodec: Codec = {
  name: "json",

  encode(message: ProtocolMessage): string {
    return JSON.stringify(message);
  },

  decode(frame: Frame): ProtocolMessage {
    if (typeof frame !== "string") {
      throw new ProtocolError("MALFORMED", "the JSON protocol uses text frames, but a binary frame arrived");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(frame);
    } catch {
      throw new ProtocolError("MALFORMED", "frame is not valid JSON");
    }
    return validate(parsed);
  },
};
