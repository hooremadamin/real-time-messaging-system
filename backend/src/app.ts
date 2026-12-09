/**
 * Builds the Express application (no listening here, so it can be mounted
 * into the same HTTP server the Socket.IO server uses).
 */
import express from "express";
import cors from "cors";
import { env } from "./config/env.js";
import { prisma } from "./db/prisma.js";
import { authRouter } from "./routes/auth.routes.js";
import { userRouter } from "./routes/user.routes.js";
import { conversationRouter } from "./routes/conversation.routes.js";
import { groupRouter } from "./routes/group.routes.js";
import { syncRouter } from "./routes/sync.routes.js";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler.js";

export function createApp() {
  const app = express();

  const origins = env.CORS_ORIGIN === "*" ? true : env.CORS_ORIGIN.split(",").map((o) => o.trim());
  app.use(cors({ origin: origins }));
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: "ok", database: "up" });
  });

  app.use("/api/auth", authRouter);
  app.use("/api/users", userRouter);
  app.use("/api/conversations", conversationRouter);
  app.use("/api/groups", groupRouter);
  app.use("/api/sync", syncRouter);

  app.use("/api", notFoundHandler);
  app.use(errorHandler);
  return app;
}
