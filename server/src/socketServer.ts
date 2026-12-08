import type { Server } from "node:http";
import { WebSocketServer } from "ws";
import type { ConnectionManager, Payload } from "./connections/connectionManager.js";
import type { MessageHandler } from "./messaging/handler.js";
import type { Metrics } from "./monitoring/metrics.js";

/**
 * Attaches the WebSocket (transport) layer to the HTTP server.
 * Every client gets its own socket and its own try/catch, so one misbehaving or
 * vanishing client can never take down the others.
 */
export function attachSocketServer(
  httpServer: Server,
  manager: ConnectionManager,
  metrics: Metrics,
  handler: MessageHandler,
  maxPayload: number,
): WebSocketServer {
  const wss = new WebSocketServer({ server: httpServer, maxPayload });

  wss.on("connection", (socket, request) => {
    const remote = (request.socket.remoteAddress ?? "unknown").replace("::ffff:", "");
    const client = manager.register(socket, remote);

    manager.send(client, JSON.stringify({ type: "connected", clientId: client.id }));

    socket.on("pong", () => manager.onPong(client));

    socket.on("message", async (data, isBinary) => {
      const payload: Payload = isBinary ? (data as Buffer) : data.toString();
      metrics.recordIncoming(Buffer.byteLength(payload));
      try {
        await handler({ client, manager, payload });
      } catch (error) {
        console.error(`handler error (${client.id.slice(0, 8)}):`, (error as Error).message);
        manager.send(client, JSON.stringify({ type: "error", reason: "internal error" }));
      }
    });

    socket.on("close", () => manager.unregister(client));
    socket.on("error", (error) => {
      console.error(`socket error (${client.id.slice(0, 8)}):`, error.message);
      manager.unregister(client);
    });
  });

  return wss;
}
