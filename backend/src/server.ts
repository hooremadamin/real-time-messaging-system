/**
 * Standalone entry point: runs the REST API on PORT.
 * When the real-time server is added, create the HTTP server here (or in the
 * socket module) and attach Socket.IO to the same server – see docs/INTEGRATION.md.
 */
import http from "node:http";
import { env } from "./config/env.js";
import { prisma } from "./db/prisma.js";
import { createApp } from "./app.js";

const server = http.createServer(createApp());

server.listen(env.PORT, "0.0.0.0", () => {
  console.log(`Chat backend listening on http://0.0.0.0:${env.PORT}  (health: /api/health)`);
});

async function shutdown(signal: string) {
  console.log(`${signal} received, shutting down...`);
  server.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
