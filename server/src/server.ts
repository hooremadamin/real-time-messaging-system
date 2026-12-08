
import express from "express";
import http from "http";
import { WebSocket, WebSocketServer } from "ws";
import {
  addClient,
  removeClient,
  getActiveConnections,
  getClients
} from "./connections/connectionManager.js";

const app = express();
const PORT = 3000;

// Create the HTTP server
const httpServer = http.createServer(app);

// Attach WebSocket to the same HTTP server
const wss = new WebSocketServer({
  server: httpServer
});

// Track connected clients
const clients = new Set<WebSocket>();

// Basic monitoring data
let totalMessages = 0;
let totalTransmitted = 0;
const recentMessageTimes: number[] = [];

// HTTP health endpoint
app.get("/", (_req, res) => {
  res.send("Real-Time Messaging Server is running!");
});

app.get("/health", (_req, res) => {
  res.json({
    status: "running",
    activeConnections: clients.size
  });
});

// Monitoring endpoint
app.get("/metrics", (_req, res) => {
  const now = Date.now();

  while (
    recentMessageTimes.length > 0 &&
    recentMessageTimes[0] < now - 10000
  ) {
    recentMessageTimes.shift();
  }

  res.json({
    activeConnections: clients.size,
    totalMessages,
    totalTransmitted,
    messagesPerSecond: recentMessageTimes.length / 10,
    uptimeSeconds: Math.floor(process.uptime())
  });
});

// Handle new WebSocket connections
wss.on("connection", (socket) => {
  clients.add(socket);

  console.log("New client connected!");
  console.log("Active clients:", clients.size);

  socket.send(JSON.stringify({
    type: "CONNECTED",
    message: "Successfully connected to server"
  }));

  // Receive messages
  socket.on("message", (data) => {
    totalMessages++;

    const message = data.toString();
    console.log("Received:", message);

    // Temporary broadcast prototype.
    // Final routing will follow Person 2's protocol design.
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
        totalTransmitted++;
        recentMessageTimes.push(Date.now());
      }
    }
  });

  // Handle disconnection
  socket.on("close", () => {
    clients.delete(socket);

    console.log("Client disconnected.");
    console.log("Active clients:", clients.size);
  });

  // Handle connection errors
  socket.on("error", (error) => {
    console.error("WebSocket error:", error.message);
  });
});

// Start listening on all network interfaces
httpServer.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log("Messaging server is running!");
  console.log(`Port: ${PORT}`);
  console.log("HTTP: http://localhost:3000");
  console.log("WebSocket: ws://localhost:3000");
  console.log("--------------------------------");
});
