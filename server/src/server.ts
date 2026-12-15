import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { findServerRoot, startServer } from "./app.js";
import { createProtocolHandler } from "./messaging/protocolHandler.js";
import { DeliveryStats } from "./monitoring/deliveryStats.js";
import { devAuthenticator } from "./storage/devAuthenticator.js";
import { MemoryStore } from "./storage/memoryStore.js";
import type { Authenticator, MessageStore } from "./storage/types.js";
import { getLanAddresses } from "./utils/network.js";

/**
 * Storage, chosen at start-up:
 *  - DATABASE MODE (the real app): when backend/.env exists or DATABASE_URL is set.
 *    Messages are saved in Person 4's PostgreSQL database, users register and
 *    log in through Person 4's API at /api, and the socket accepts their JWTs.
 *  - MEMORY MODE (quick tests without a database): STORAGE=memory, or no
 *    database configured. Messages are lost on restart; users 1-4 log in with
 *    the tokens "dev-1" .. "dev-4".
 */

// Take only the database and login settings from backend/.env. Its PORT (4000)
// belongs to Person 4's stand-alone API and must not move this server.
const backendEnvFile = path.resolve(findServerRoot(), "../backend/.env");
if (process.env.STORAGE !== "memory" && fs.existsSync(backendEnvFile)) {
  const values = parseEnv(fs.readFileSync(backendEnvFile, "utf8"));
  for (const key of ["DATABASE_URL", "JWT_SECRET", "JWT_EXPIRES_IN", "BCRYPT_ROUNDS", "CORS_ORIGIN"]) {
    if (process.env[key] === undefined && values[key] !== undefined) process.env[key] = values[key];
  }
}
const useDatabase = process.env.STORAGE !== "memory" && Boolean(process.env.DATABASE_URL);

let store: MessageStore;
let auth: Authenticator;
let api: Parameters<typeof startServer>[2];
let closeStorage = async () => {};
let devConversations: { id: number; members: number[] }[] = [];

if (useDatabase) {
  // Loaded only here: Person 4's code checks the database settings as soon as it is imported.
  const db = await import("./storage/postgresStore.js");
  store = db.postgresStore;
  auth = db.jwtAuthenticator;
  api = db.createApiApp();
  closeStorage = db.closeDatabase;
  try {
    await store.latestSeq();
  } catch (error) {
    console.error(`Cannot reach the database (${(error as Error).message}).`);
    console.error("Start it with:  docker compose up -d   (from the project folder), then run this again.");
    process.exit(1);
  }
} else {
  const memory = new MemoryStore();
  devConversations = memory.seedDev(4);
  store = memory;
  auth = devAuthenticator;
}

const delivery = new DeliveryStats();
const server = await startServer({}, createProtocolHandler({ store, auth, stats: delivery }), api, delivery);

console.log("--------------------------------------------------");
console.log("Pulse server is running (listening on all interfaces)");
console.log(`  Storage: ${useDatabase ? "PostgreSQL database (messages are kept)" : "MEMORY ONLY (messages are lost on restart)"}`);
console.log(`  Laptop : http://localhost:${server.port}        dashboard: /dashboard`);
for (const ip of getLanAddresses()) {
  console.log(`  Phones : http://${ip}:${server.port}`);
}
if (!useDatabase) {
  console.log("  Dev login tokens: dev-1 .. dev-4. Conversations:");
  for (const c of devConversations) console.log(`    #${c.id}: users ${c.members.join(", ")}`);
}
console.log("--------------------------------------------------");

// Ctrl+C: close every socket cleanly before exiting.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    console.log(`\n${signal} received, shutting down...`);
    await server.stop();
    await closeStorage();
    process.exit(0);
  });
}
