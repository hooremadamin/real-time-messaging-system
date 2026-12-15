/**
 * Public API of the backend for the real-time (socket) layer.
 *
 *   import { createApp, verifyToken, messageService, chatEvents } from "../backend/src/index.js";
 *
 * See docs/INTEGRATION.md for a full Socket.IO example.
 */
export { createApp } from "./app.js";
export { prisma } from "./db/prisma.js";
export { env } from "./config/env.js";
export { verifyToken, signToken, type AuthUser } from "./auth/jwt.js";
export { chatEvents, type ChatEventMap } from "./realtime/events.js";
export { AppError } from "./utils/errors.js";
export * as validation from "./utils/validation.js";
export * as userService from "./services/user.service.js";
export * as conversationService from "./services/conversation.service.js";
export * as messageService from "./services/message.service.js";
export * as groupService from "./services/group.service.js";
export type * from "./services/dto.js";
