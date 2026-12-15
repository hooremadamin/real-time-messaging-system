import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type RequestHandler } from "express";
import { ConnectionManager } from "./connections/connectionManager.js";
import { defaultConfig, type ServerConfig } from "./config.js";
import type { MessageHandler } from "./messaging/handler.js";
import { createProtocolHandler } from "./messaging/protocolHandler.js";
import type { DeliveryStats } from "./monitoring/deliveryStats.js";
import { Metrics } from "./monitoring/metrics.js";
import { registerMonitoringRoutes } from "./monitoring/routes.js";
import { attachSocketServer } from "./socketServer.js";
import { devAuthenticator } from "./storage/devAuthenticator.js";
import { MemoryStore } from "./storage/memoryStore.js";

/**
 * The server package folder (the one with package.json). Found by walking up
 * from this file, so it is right both when run from src/ with tsx and when run
 * compiled from dist/server/src/ with node.
 */
export function findServerRoot(start = path.dirname(fileURLToPath(import.meta.url))): string {
  for (let dir = start; ; dir = path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (fs.existsSync(manifest)) {
      try {
        if (JSON.parse(fs.readFileSync(manifest, "utf8")).name === "messaging-server") return dir;
      } catch {
        // not readable as JSON: keep looking higher up
      }
    }
    if (path.dirname(dir) === dir) throw new Error(`messaging-server package.json not found above ${start}`);
  }
}

const serverRoot = findServerRoot();
// Built React app (Person 3). If present the server also serves it, so phones only need one URL.
const clientDist = path.resolve(serverRoot, "../client/dist");
const dashboardFile = path.join(serverRoot, "public", "dashboard.html");

export interface RunningServer {
  port: number;
  manager: ConnectionManager;
  metrics: Metrics;
  stop: () => Promise<void>;
}

/** Builds and starts the whole server. Used by server.ts and by the automated tests. */
export async function startServer(
  config: Partial<ServerConfig> = {},
  // Default: in-memory storage and dev login, until Person 4's database and JWT login are connected.
  handler: MessageHandler = createProtocolHandler({ store: new MemoryStore(), auth: devAuthenticator }),
  /** Person 4's HTTP API (login, users, chats, groups, history), mounted before the app's pages. */
  api?: RequestHandler,
  /** The same DeliveryStats given to the handler, shown on the dashboard. */
  delivery?: DeliveryStats,
): Promise<RunningServer> {
  const cfg = { ...defaultConfig, ...config };
  const app = express();
  const httpServer = http.createServer(app);
  const metrics = new Metrics();
  const manager = new ConnectionManager(metrics);

  registerMonitoringRoutes(app, manager, metrics, dashboardFile, delivery);
  if (api) app.use(api);

  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get("/{*splat}", (_req, res) => res.sendFile(path.join(clientDist, "index.html")));
  } else {
    app.get("/", (_req, res) => res.send("Pulse server is running. Dashboard: /dashboard"));
  }

  const wss = attachSocketServer(httpServer, manager, metrics, handler, cfg.maxPayloadBytes);
  manager.startHeartbeat(cfg.heartbeatMs);

  await new Promise<void>((resolve) => httpServer.listen(cfg.port, "0.0.0.0", resolve));
  const port = (httpServer.address() as AddressInfo).port;

  const stop = async () => {
    manager.stopHeartbeat();
    manager.closeAll();
    for (const client of manager.list()) client.socket.terminate();
    wss.close();
    httpServer.closeAllConnections();
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  };

  return { port, manager, metrics, stop };
}
