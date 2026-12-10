import type { Client, ConnectionManager } from "../connections/connectionManager.js";
import type { Codec } from "../protocols/codec.js";
import { jsonCodec } from "../protocols/jsonCodec.js";
import { build, ProtocolError, type ProtocolMessage } from "../protocols/message.js";
import type { MessageHandler } from "./handler.js";

/**
 * The real message handler (Person 2), in place of Person 1's stub.
 *
 *   frame --decode--> ProtocolMessage --handle--> reply / forward --encode--> frame
 *
 * Every frame is decoded by the codec first, so a message that is not valid in
 * the protocol is answered with an "error" message and goes no further.
 *
 *   hello  {userId}       -> binds this connection to userId, answers hello_ok
 *   chat   {id, to, text} -> forwarded to every device of `to`, with `from` set by
 *                            the server; the sender gets ack {ackId: id, delivered}
 *
 * Still to come: choosing the protocol per connection (custom binary protocol),
 * duplicate detection and retries, and Person 4's JWT + database instead of hello.
 */
export function createProtocolHandler(codec: Codec = jsonCodec): MessageHandler {
  const reply = (manager: ConnectionManager, client: Client, message: ProtocolMessage) =>
    manager.send(client, codec.encode(message));

  return ({ client, manager, payload }) => {
    let message: ProtocolMessage;
    try {
      message = codec.decode(payload);
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error; // socketServer turns this into an "internal error" reply
      reply(manager, client, build.error(error.code, error.message, error.refId));
      return;
    }

    switch (message.type) {
      case "hello":
        manager.bindUser(client, message.userId);
        reply(manager, client, build.helloOk(message.userId, codec.name));
        return;

      case "chat": {
        if (!client.userId) {
          reply(manager, client, build.error("NOT_IDENTIFIED", "send hello before chat messages", message.id));
          return;
        }
        // The server, not the client, says who the message is from.
        const forwarded = { ...message, from: client.userId };
        const delivered = manager.sendToUser(message.to, codec.encode(forwarded));
        reply(manager, client, build.ack(message.id, delivered));
        return;
      }

      default:
        // hello_ok, ack and error are only sent by the server.
        reply(manager, client, build.error("UNEXPECTED_TYPE", `clients may not send "${message.type}"`, message.id));
    }
  };
}

export const protocolHandler = createProtocolHandler();
