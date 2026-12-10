/**
 * End-to-end latency + throughput benchmark (Person 1's performance metric).
 *
 *   npx tsx scripts/latency-bench.ts [ws://host:3000] [messages=200] [payloadBytes=64] [mode=sequential|burst] [protocol=json|custom]
 *
 * Run it once per protocol with the same other arguments to compare them (Person 2).
 *
 * Two bot clients run in THIS process, so sender and receiver share one clock and
 * the one-way latency (send -> server -> receive) is measured without clock-skew.
 * Run it from the laptop (loopback) and from a second machine on the Wi-Fi
 * to see the effect of the real network.
 */
import { performance } from "node:perf_hooks";
import { WebSocket } from "ws";
import { customCodec } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import { build } from "../src/protocols/message.js";

const url = process.argv[2] ?? "ws://localhost:3000";
const count = Number(process.argv[3] ?? 200);
const size = Number(process.argv[4] ?? 64);
const mode = process.argv[5] ?? "sequential";
const protocol = process.argv[6] ?? "json";
if (protocol !== "json" && protocol !== "custom") throw new Error('protocol must be "json" or "custom"');
const codec = protocol === "custom" ? customCodec : jsonCodec;

const open = (userId: string) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("error", reject);
    ws.once("open", () => {
      ws.send(codec.encode(build.hello(userId)));
      ws.once("message", () => ws.once("message", () => resolve(ws))); // "connected" then "hello_ok"
    });
  });

const sender = await open(`bench-a-${Date.now()}`);
const receiverName = `bench-b-${Date.now()}`;
const receiver = await open(receiverName);

const padding = "x".repeat(Math.max(0, size));
const latencies: number[] = [];
// Send time of each message id, kept on this side so the timing does not add bytes to the message.
const sentAt = new Map<string, number>();
let bytesSent = 0;
let bytesReceived = 0;
let startedAt = 0;

const done = new Promise<void>((resolve) => {
  receiver.on("message", (data, isBinary) => {
    const frame = data as Buffer;
    const msg = codec.decode(isBinary ? frame : frame.toString());
    bytesReceived += frame.length;
    if (msg.type !== "chat") return;
    latencies.push(performance.now() - sentAt.get(msg.id)!);
    if (latencies.length === count) resolve();
    else if (mode === "sequential") sendOne();
  });
});

function sendOne() {
  const message = build.chat(receiverName, padding);
  sentAt.set(message.id, performance.now());
  const frame = codec.encode(message);
  bytesSent += Buffer.byteLength(frame);
  sender.send(frame);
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
  protocol,
  mode,
  messages: count,
  "text length (chars)": size,
  "chat frame sent (bytes)": (bytesSent / count).toFixed(1),
  "chat frame received (bytes)": (bytesReceived / count).toFixed(1),
  "avg latency (ms)": avg.toFixed(3),
  "p50 (ms)": pct(0.5).toFixed(3),
  "p95 (ms)": pct(0.95).toFixed(3),
  "min (ms)": sorted[0].toFixed(3),
  "max (ms)": sorted[sorted.length - 1].toFixed(3),
  "throughput (msg/s)": (count / elapsedS).toFixed(0),
  "throughput (KB/s received)": (bytesReceived / 1024 / elapsedS).toFixed(1),
});
sender.close();
receiver.close();
