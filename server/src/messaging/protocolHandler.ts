import type { Client, ConnectionManager, Payload } from "../connections/connectionManager.js";
import type { Codec } from "../protocols/codec.js";
import { customCodec } from "../protocols/customCodec.js";
import { jsonCodec } from "../protocols/jsonCodec.js";
import {
  build,
  ProtocolError,
  SERVER_ONLY_TYPES,
  type ChatMessage,
  type DeliveredMessage,
  type HelloMessage,
  type ProtocolMessage,
} from "../protocols/message.js";
import { NotMemberError, UnauthorizedError, type Authenticator, type MessageStore } from "../storage/types.js";
import type { MessageHandler } from "./handler.js";

/**
 * The message handler (Person 2).
 *
 *   frame --decode--> ProtocolMessage --handle--> store / reply / forward --encode--> frame
 *
 * CHOOSING THE PROTOCOL. The kind of WebSocket frame says which protocol it is
 * in (text = JSON, binary = custom). The protocol of a connection's `hello`
 * becomes that connection's protocol: every reply and every message sent to it
 * is encoded in it. After hello, frames in the other protocol are refused with
 * WRONG_PROTOCOL; a new hello in the other protocol switches.
 *
 * RELIABILITY (no loss, no duplicates), together with the client:
 *  1. A chat message is STORED before anyone is told about it. The `ack` to the
 *     sender carries its `seq`; until the ack arrives, the client re-sends with
 *     the SAME id.
 *  2. A re-sent message with an id that is already stored is not stored or
 *     forwarded again; the sender just gets the ack again (no duplicates).
 *  3. Live delivery is best effort: a phone in airplane mode looks connected
 *     for a few seconds and what is sent to it then is lost. That is fine,
 *     because of 4.
 *  4. On every (re)connection the client's hello says the highest `seq` it has
 *     (`since`), and the server sends every stored message after it (no loss).
 *  5. The receiving client sends `delivered` receipts; they are recorded and
 *     passed on to the other members so the sender can show "delivered".
 *
 * ORDER. Messages are handled one at a time, in arrival order. So every
 * connection receives chat messages in increasing seq order, and no live
 * message can slip in while a reconnect sync is being sent. A client can
 * therefore keep "the highest seq I have" as its `since`. (Known limit: with a
 * database every message waits for the previous one to be stored. That is
 * plenty for a LAN chat, but it caps throughput.)
 */

/** The protocol a frame is written in, from its WebSocket frame kind. */
export const codecForFrame = (payload: Payload): Codec => (typeof payload === "string" ? jsonCodec : customCodec);

export interface ProtocolHandlerOptions {
  store: MessageStore;
  auth: Authenticator;
  /** How many missed messages to read from the store at a time during a sync. */
  syncBatchSize?: number;
}

/** What the handler knows about one connection after its hello. */
interface Session {
  codec: Codec;
  userId?: number;
}

export function createProtocolHandler({ store, auth, syncBatchSize = 500 }: ProtocolHandlerOptions): MessageHandler {
  const sessions = new WeakMap<Client, Session>(); // a WeakMap, so a session disappears with its connection

  /** Runs tasks one at a time, in the order they were queued. */
  let queue: Promise<void> = Promise.resolve();
  const serially = (task: () => Promise<void>): Promise<void> => {
    const run = queue.then(task);
    queue = run.catch(() => {});
    return run;
  };

  /** Sends a message to one connection, in that connection's protocol. */
  const sendTo = (manager: ConnectionManager, client: Client, message: ProtocolMessage, fallback: Codec = jsonCodec) =>
    manager.send(client, (sessions.get(client)?.codec ?? fallback).encode(message));

  /** Sends a message to every logged-in device of these users, encoding it at most once per protocol. */
  const sendToUsers = (manager: ConnectionManager, userIds: number[], message: ProtocolMessage, except?: Client) => {
    const wanted = new Set(userIds);
    const frames = new Map<Codec, Payload>();
    for (const device of manager.list()) {
      const session = sessions.get(device);
      if (device === except || session?.userId === undefined || !wanted.has(session.userId)) continue;
      if (!frames.has(session.codec)) frames.set(session.codec, session.codec.encode(message));
      manager.send(device, frames.get(session.codec)!);
    }
  };

  async function onHello(manager: ConnectionManager, client: Client, hello: HelloMessage, codec: Codec) {
    const userId = await auth.verify(hello.token); // throws UnauthorizedError
    sessions.set(client, { codec, userId });
    manager.bindUser(client, String(userId));
    sendTo(manager, client, build.helloOk(userId, codec.name));

    // Offline sync: everything stored after the client's `since`, oldest first.
    let since = hello.since;
    for (;;) {
      const { messages, hasMore } = await store.missedSince(userId, since, syncBatchSize);
      for (const m of messages) sendTo(manager, client, build.storedChat(m));
      if (messages.length > 0) since = messages[messages.length - 1]!.seq;
      if (!hasMore) break;
    }
    sendTo(manager, client, build.syncDone(since));
  }

  async function onChat(manager: ConnectionManager, client: Client, userId: number, chat: ChatMessage) {
    // Whatever seq/from the client wrote is ignored: the store sets them.
    const { message, memberIds, duplicate } = await store.save({
      senderId: userId,
      conversationId: chat.conversationId,
      id: chat.id,
      text: chat.text,
    });
    // A retry of a stored message is only acked again, never forwarded twice.
    if (!duplicate) sendToUsers(manager, memberIds, build.storedChat(message), client);
    sendTo(manager, client, build.ack(chat.id, message.seq));
  }

  async function onDelivered(manager: ConnectionManager, userId: number, receipt: DeliveredMessage) {
    const memberIds = await store.markDelivered(userId, receipt.conversationId, receipt.seq);
    const others = memberIds.filter((id) => id !== userId);
    sendToUsers(manager, others, build.delivered(receipt.conversationId, receipt.seq, userId));
  }

  return ({ client, manager, payload }) => {
    const frameCodec = codecForFrame(payload);
    const reply = (message: ProtocolMessage) => sendTo(manager, client, message, frameCodec);

    let message: ProtocolMessage;
    try {
      message = frameCodec.decode(payload);
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      reply(build.error(error.code, error.message, error.refId));
      return;
    }

    const session = sessions.get(client);
    if (message.type !== "hello" && session && session.codec !== frameCodec) {
      reply(build.error("WRONG_PROTOCOL", `this connection uses the ${session.codec.name} protocol; send a new hello to switch`, message.id));
      return;
    }
    if (SERVER_ONLY_TYPES.includes(message.type)) {
      reply(build.error("UNEXPECTED_TYPE", `clients may not send "${message.type}"`, message.id));
      return;
    }

    const msg = message;
    return serially(async () => {
      try {
        if (msg.type === "hello") return await onHello(manager, client, msg, frameCodec);

        const userId = sessions.get(client)?.userId;
        if (userId === undefined) {
          reply(build.error("NOT_IDENTIFIED", "send a successful hello first", msg.id));
          return;
        }
        if (msg.type === "chat") await onChat(manager, client, userId, msg);
        else if (msg.type === "delivered") await onDelivered(manager, userId, msg);
      } catch (error) {
        if (error instanceof UnauthorizedError) reply(build.error("UNAUTHORIZED", error.message, msg.id));
        else if (error instanceof NotMemberError) reply(build.error("NOT_MEMBER", error.message, msg.id));
        else {
          console.error(`protocol handler error (${client.id.slice(0, 8)}):`, error);
          reply(build.error("INTERNAL", "internal server error", msg.id));
        }
      }
    });
  };
}
