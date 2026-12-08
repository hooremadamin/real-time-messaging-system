/**
 * End-to-end latency + throughput benchmark (Person 1's performance metric).
 *
 *   npx tsx scripts/latency-bench.ts [ws://host:3000] [messages=200] [payloadBytes=64] [mode=sequential|burst]
 *
 * Two bot clients run in THIS process, so sender and receiver share one clock and
 * the one-way latency (send -> server -> receive) is measured without clock-skew.
 * Run it from the laptop (loopback) and from a second machine on the Wi-Fi
 * to see the effect of the real network.
 */
import { performance } from "node:perf_hooks";
import { WebSocket } from "ws";

const url = process.argv[2] ?? "ws://localhost:3000";
const count = Number(process.argv[3] ?? 200);
const size = Number(process.argv[4] ?? 64);
const mode = process.argv[5] ?? "sequential";

const open = (userId: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("error", reject);
    ws.once("open", () => {
      ws.send(JSON.stringify({ type: "hello", userId }));
      ws.once("message", () => ws.once("message", () => resolve(ws))); // "connected" then "hello_ok"
    });
  });

const sender = await open(`bench-a-${Date.now()}`);
const receiverName = `bench-b-${Date.now()}`;
const receiver = await open(receiverName);

const padding = "x".repeat(Math.max(0, size));
const latencies: number[] = [];
let next = 0;
let startedAt = 0;

const done = new Promise<void>((resolve) => {
  receiver.on("message", (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.type !== "message") return;
    latencies.push(performance.now() - msg.sentAt);
    if (latencies.length === count) resolve();
    else if (mode === "sequential") sendOne();
  });
});

function sendOne() {
  const id = String(++next);
  sender.send(JSON.stringify({ type: "message", id, to: receiverName, sentAt: performance.now(), text: padding }));
}

startedAt = performance.now();
if (mode === "burst") for (let i = 0; i < count; i++) sendOne();
else sendOne();
await done;
const elapsedS = (performance.now() - startedAt) / 1000;

const sorted = [...latencies].sort((a, b) => a - b);
const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
const avg = sorted.reduce((s, v) => s + v, 0) / sorted.length;

console.table({
  mode,
  messages: count,
  payloadBytes: size,
  "avg latency (ms)": avg.toFixed(3),
  "p50 (ms)": pct(0.5).toFixed(3),
  "p95 (ms)": pct(0.95).toFixed(3),
  "min (ms)": sorted[0].toFixed(3),
  "max (ms)": sorted[sorted.length - 1].toFixed(3),
  "throughput (msg/s)": (count / elapsedS).toFixed(0),
});
sender.close();
receiver.close();
