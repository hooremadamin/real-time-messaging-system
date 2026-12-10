import type { Codec as SharedCodec } from "../../../protocol/src/codec.js";
import type { Payload } from "../connections/connectionManager.js";
import type { ProtocolMessage, ProtocolName } from "./message.js";

/**
 * A protocol as the server uses it. The codecs themselves live in the shared
 * protocol/ folder (so the server and the phone app run the SAME code); this
 * wrapper only turns their byte arrays into Node Buffers, which the transport
 * layer sends as binary frames.
 */
export interface Codec {
  readonly name: ProtocolName;
  encode(message: ProtocolMessage): Payload;
  decode(payload: Payload): ProtocolMessage;
}

export function forServer(shared: SharedCodec): Codec {
  return {
    name: shared.name,
    encode(message) {
      const frame = shared.encode(message);
      // Same memory, no copy: a Buffer is a Uint8Array with Node's extra methods.
      return typeof frame === "string" ? frame : Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
    },
    decode: (payload) => shared.decode(payload),
  };
}
