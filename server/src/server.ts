import { startServer } from "./app.js";
import { createProtocolHandler } from "./messaging/protocolHandler.js";
import { devAuthenticator } from "./storage/devAuthenticator.js";
import { MemoryStore } from "./storage/memoryStore.js";
import { getLanAddresses } from "./utils/network.js";

// TEMPORARY until Person 4's database and JWT login are connected: messages are
// kept in memory, users 1-4 log in with the tokens "dev-1" .. "dev-4", and the
// conversations below exist from the start.
const store = new MemoryStore();
const conversations = store.seedDev(4);
const server = await startServer({}, createProtocolHandler({ store, auth: devAuthenticator }));

console.log("--------------------------------------------------");
console.log("Messaging server is running (listening on all interfaces)");
console.log(`  Laptop : http://localhost:${server.port}/dashboard`);
for (const ip of getLanAddresses()) {
  console.log(`  Phones : http://${ip}:${server.port}        (WebSocket ws://${ip}:${server.port})`);
  console.log(`  Metrics: http://${ip}:${server.port}/dashboard`);
}
console.log("  Dev login tokens: dev-1 .. dev-4. Conversations:");
for (const c of conversations) console.log(`    #${c.id}: users ${c.members.join(", ")}`);
console.log("--------------------------------------------------");

// Ctrl+C: close every socket cleanly before exiting.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    console.log(`\n${signal} received, shutting down...`);
    await server.stop();
    process.exit(0);
  });
}
