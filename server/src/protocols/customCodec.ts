import { customCodec as shared } from "../../../protocol/src/customCodec.js";
import { forServer } from "./codec.js";

export { HEADER_BYTES } from "../../../protocol/src/customCodec.js";

/** Protocol 2 (custom binary), from the shared protocol/ folder. */
export const customCodec = forServer(shared);
