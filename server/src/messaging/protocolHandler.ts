import type { Client, ConnectionManager, Payload } from "../connections/connectionManager.js";
import type { Codec } from "../protocols/codec.js";
import { customCodec } from "../protocols/customCodec.js";
import { jsonCodec } from "../protocols/jsonCodec.js";
import { build, ProtocolError, type ProtocolMessage } from "../protocols/message.js";
import type { MessageHandler } from "./handler.js";

/**
 * The message handler (Person 2).
 *
 *   frame --decode--> ProtocolMessage --handle--> reply / forward --encode--> frame
 *
 * Choosing the protocol: the kind of WebSocket frame says which protocol it is
 * in (text = JSON, binary = custom). The protocol of a connection's `hello`
 * becomes that connection's protocol: every reply and every message forwarded
 * to it is encoded in it. After hello, frames in the other protocol are refused
 * with WRONG_PROTOCOL; a new hello in the other protocol switches it.
 *
 * A message is decoded ONCE and re-encoded for each recipient in that
 * recipient's own protocol, so a JSON phone and a binary phone can chat.
 *
 *   hello  {userId}       -> binds this connection to userId, answers hello_ok
 *   chat   {id, to, text} -> forwarded to every device of `to`, with `from` set by
 *                            the server; the sender gets ack {ackId: id, delivered}
 *
 * Still to come: duplicate detection and retries, and Person 4's JWT + database
 * instead of hello.
 */

/** The protocol a frame is written in, from its WebSocket frame kind. */
export const codecForFrame = (payload: Payload): Codec => (typeof payload === "string" ? jsonCodec : customCodec);

export function createProtocolHandler(): MessageHandler {
  /** Protocol each connection chose in its hello. A WeakMap, so it disappears with the connection. */
  const chosen = new WeakMap<Client, Codec>();
  const send = (manager: ConnectionManager, client: Client, message: ProtocolMessage, codec: Codec) =>
    manager.send(client, codec.encode(message));

  return ({ client, manager, payload }) => {
    const frameCodec = codecForFrame(payload);
    const current = chosen.get(client);
    // Before hello, answer in the protocol the client just used.
    const replyCodec = current ?? frameCodec;
    const reply = (message: ProtocolMessage) => send(manager, client, message, replyCodec);

    let message: ProtocolMessage;
    try {
      message = frameCodec.decode(payload);
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error; // socketServer turns this into an "internal error" reply
      reply(build.error(error.code, error.message, error.refId));
      return;
    }

    if (message.type === "hello") {
      chosen.set(client, frameCodec);
      manager.bindUser(client, message.userId);
      send(manager, client, build.helloOk(message.userId, frameCodec.name), frameCodec);
      return;
    }

    if (current && current !== frameCodec) {
      reply(
        build.error(
          "WRONG_PROTOCOL",
          `this connection uses the ${current.name} protocol; send a new hello to switch`,
          message.id,
        ),
      );
      return;
    }

    switch (message.type) {
      case "chat": {
        if (!client.userId) {
          reply(build.error("NOT_IDENTIFIED", "send hello before chat messages", message.id));
          return;
        }
        // The server, not the client, says who the message is from.
        const forwarded = { ...message, from: client.userId };
        // Encode at most once per protocol, then send to each of the recipient's devices.
        const frames = new Map<Codec, Payload>();
        let delivered = 0;
        for (const device of manager.list()) {
          if (device.userId !== message.to) continue;
          const codec = chosen.get(device) ?? jsonCodec;
          if (!frames.has(codec)) frames.set(codec, codec.encode(forwarded));
          if (manager.send(device, frames.get(codec)!)) delivered++;
        }
        reply(build.ack(message.id, delivered));
        return;
      }

      default:
        // hello_ok, ack and error are only sent by the server.
        reply(build.error("UNEXPECTED_TYPE", `clients may not send "${message.type}"`, message.id));
    }
  };
}

export const protocolHandler = createProtocolHandler();
