import { jsonCodec as shared } from "../../../protocol/src/jsonCodec.js";
import { forServer } from "./codec.js";

/** Protocol 1 (JSON), from the shared protocol/ folder. */
export const jsonCodec = forServer(shared);
