/**
 * In-process event bus between the persistence layer (this backend) and the
 * real-time layer (Socket.IO / WebSocket server written by teammates).
 *
 * Services emit an event AFTER the change is committed to the database.
 * The socket layer subscribes and pushes the change to connected clients, e.g.
 *
 *   chatEvents.on("message:created", ({ message, recipientIds }) => {
 *     for (const id of recipientIds) io.to(`user:${id}`).emit("message:new", message);
 *   });
 *
 * This keeps the database code free of any socket code, and means messages
 * sent through the REST API are delivered live too.
 */
import { EventEmitter } from "node:events";
import type { ConversationDTO, MemberDTO, MessageDTO } from "../services/dto.js";

export interface ChatEventMap {
  /** A new message was stored. `recipientIds` = all members (sender included, for multi-device). */
  "message:created": [{ message: MessageDTO; recipientIds: number[] }];
  /** A conversation was created or a user was added to one (new DM, new group, user joined/added). */
  "conversation:created": [{ conversation: ConversationDTO; recipientIds: number[] }];
  /** Group name or member list/roles changed. `recipientIds` = current members. */
  "conversation:updated": [{ conversation: ConversationDTO; recipientIds: number[] }];
  /** Users stopped being members (left or removed). They should drop the chat / leave the room. */
  "conversation:members-removed": [{ conversationId: number; removedUserIds: number[]; removedBy: number }];
  /** Members joined or were added. */
  "conversation:members-added": [{ conversationId: number; members: MemberDTO[]; addedBy: number }];
}

class ChatEventBus extends EventEmitter<ChatEventMap> {}

export const chatEvents = new ChatEventBus();
