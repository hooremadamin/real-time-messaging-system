// Everything the phone app (Person 3) needs from the protocol, in one import:
//   import { ChatClient } from "../../protocol/src/index";
export * from "./message.js";
export type { Codec, Frame } from "./codec.js";
export { frameSize, webSocketHeaderSize } from "./codec.js";
export { jsonCodec } from "./jsonCodec.js";
export { customCodec, HEADER_BYTES } from "./customCodec.js";
export * from "./client.js";
