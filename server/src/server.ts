import { startServer } from "./app.js";
import { getLanAddresses } from "./utils/network.js";

const server = await startServer();

console.log("--------------------------------------------------");
console.log("Messaging server is running (listening on all interfaces)");
console.log(`  Laptop : http://localhost:${server.port}/dashboard`);
for (const ip of getLanAddresses()) {
  console.log(`  Phones : http://${ip}:${server.port}        (WebSocket ws://${ip}:${server.port})`);
  console.log(`  Metrics: http://${ip}:${server.port}/dashboard`);
}
console.log("--------------------------------------------------");

// Ctrl+C: close every socket cleanly before exiting.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    console.log(`\n${signal} received, shutting down...`);
    await server.stop();
    process.exit(0);
  });
}
