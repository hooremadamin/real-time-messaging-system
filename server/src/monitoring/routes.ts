import type { Express } from "express";
import type { ConnectionManager } from "../connections/connectionManager.js";
import type { DeliveryStats } from "./deliveryStats.js";
import type { Metrics } from "./metrics.js";

/**
 * Monitoring API consumed by the live dashboard (and by anyone with curl):
 *   GET /dashboard             live HTML dashboard
 *   GET /api/metrics           one JSON snapshot (also /metrics)
 *   GET /api/metrics/stream    Server-Sent Events, one snapshot per second (no page reload needed)
 *   GET /health                liveness check
 */
export function registerMonitoringRoutes(
  app: Express,
  manager: ConnectionManager,
  metrics: Metrics,
  /** Absolute path of public/dashboard.html (app.ts finds it, so it works from src/ and from dist/). */
  dashboardFile: string,
  /** Optional delivery counters from the protocol handler (null on the dashboard when absent). */
  delivery?: DeliveryStats,
): void {
  const build = () => ({
    ...metrics.snapshot(manager.activeCount),
    delivery: delivery?.snapshot() ?? null,
    connections: manager.list().map((c) => ({
      id: c.id.slice(0, 8),
      userId: c.userId ?? null,
      userName: c.userName ?? null,
      address: c.remoteAddress,
      rttMs: c.rttMs,
      connectedSeconds: Math.floor((Date.now() - c.connectedAt) / 1000),
    })),
  });

  app.get("/health", (_req, res) => {
    res.json({ status: "running", activeConnections: manager.activeCount });
  });

  app.get(["/api/metrics", "/metrics"], (_req, res) => res.json(build()));

  app.get("/api/metrics/stream", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    const push = () => res.write(`data: ${JSON.stringify(build())}\n\n`);
    push();
    const timer = setInterval(push, 1000);
    req.on("close", () => clearInterval(timer));
  });

  app.get("/dashboard", (_req, res) => res.sendFile(dashboardFile));
}
