/**
 * /api/sync – offline message retrieval for reconnecting clients.
 */
import { Router } from "express";
import { z } from "zod";
import * as messages from "../services/message.service.js";
import { currentUser, requireAuth } from "../middleware/auth.js";
import { idSchema, parse } from "../utils/validation.js";

export const syncRouter = Router();
syncRouter.use(requireAuth);

// GET /api/sync?since=<highest message id the client has>&limit=500
syncRouter.get("/", async (req, res) => {
  const query = parse(
    z.object({
      since: z.coerce.number().int().min(0).optional(),
      limit: z.coerce.number().int().min(1).max(1000).optional(),
    }),
    req.query,
  );
  res.json(await messages.getMissedMessages(currentUser(req).userId, query));
});

// POST /api/sync/ack { messageId, conversationId? } – confirm receipt up to messageId.
syncRouter.post("/ack", async (req, res) => {
  const { messageId, conversationId } = parse(
    z.object({ messageId: idSchema, conversationId: idSchema.optional() }),
    req.body,
  );
  await messages.acknowledgeDelivery(currentUser(req).userId, messageId, conversationId);
  res.status(204).end();
});
