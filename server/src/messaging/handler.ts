import type { Client, ConnectionManager, Payload } from "../connections/connectionManager.js";

/**
 * The seam between Person 1 (transport) and Persons 2 / 4 (protocol + database).
 *
 * The transport layer hands every raw frame to a MessageHandler and knows nothing
 * about its format. Person 2 replaces the stub with the real JSON / custom-protocol
 * codec, Person 4 adds JWT identification and persistence inside it.
 */
export interface MessageContext {
  client: Client;
  manager: ConnectionManager;
  /** Text frames arrive as string, binary frames as Buffer (useful for a compact custom protocol). */
  payload: Payload;
}

export type MessageHandler = (ctx: MessageContext) => void | Promise<void>;
