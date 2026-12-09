/**
 * /api/conversations – chat list, direct chats, history, sending, read receipts.
 * Works for both direct chats and groups (a group is a conversation too).
 */
import { Router } from "express";
import { z } from "zod";
import * as conversations from "../services/conversation.service.js";
import * as messages from "../services/message.service.js";
import { currentUser, requireAuth } from "../middleware/auth.js";
import { clientMessageIdSchema, idSchema, messageContentSchema, parse } from "../utils/validation.js";

export const conversationRouter = Router();
conversationRouter.use(requireAuth);

// The user's chat list (direct + groups) with last message and unread count.
conversationRouter.get("/", async (req, res) => {
  res.json({ conversations: await conversations.listConversations(currentUser(req).userId) });
});

// Open (or create) the one-to-one chat with another user.
conversationRouter.post("/direct", async (req, res) => {
  const { userId } = parse(z.object({ userId: idSchema }), req.body);
  const result = await conversations.getOrCreateDirectConversation(currentUser(req).userId, userId);
  res.status(result.created ? 201 : 200).json(result);
});

conversationRouter.get("/:conversationId", async (req, res) => {
  const id = parse(idSchema, req.params.conversationId);
  res.json({ conversation: await conversations.getConversation(id, currentUser(req).userId) });
});

// History: ?limit=50, ?before=<messageId> to scroll up, ?after=<messageId> to catch up.
const HistoryQuery = z.object({
  before: idSchema.optional(),
  after: z.coerce.number().int().min(0).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
conversationRouter.get("/:conversationId/messages", async (req, res) => {
  const id = parse(idSchema, req.params.conversationId);
  const query = parse(HistoryQuery, req.query);
  res.json(await messages.getHistory(id, currentUser(req).userId, query));
});

// Send a message over HTTP (the socket server calls messageService.sendMessage directly).
const SendBody = z.object({ content: messageContentSchema, clientMessageId: clientMessageIdSchema.optional() });
conversationRouter.post("/:conversationId/messages", async (req, res) => {
  const id = parse(idSchema, req.params.conversationId);
  const body = parse(SendBody, req.body);
  const result = await messages.sendMessage({ senderId: currentUser(req).userId, conversationId: id, ...body });
  res.status(result.duplicate ? 200 : 201).json({ message: result.message, duplicate: result.duplicate });
});

// Mark messages up to messageId as read.
conversationRouter.post("/:conversationId/read", async (req, res) => {
  const id = parse(idSchema, req.params.conversationId);
  const { messageId } = parse(z.object({ messageId: idSchema }), req.body);
  await conversations.markRead(id, currentUser(req).userId, messageId);
  res.status(204).end();
});
