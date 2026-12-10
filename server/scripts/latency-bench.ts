/**
 * End-to-end latency + throughput benchmark (Person 1's performance metric,
 * extended by Person 2 to compare the two protocols).
 *
 *   npx tsx scripts/latency-bench.ts [ws://host:3000] [messages=200] [textLength=64] [mode=sequential|burst] [protocol=json|custom] [conversation=1]
 *
 * Run it once per protocol with the same other arguments to compare them.
 *
 * Two bot clients run in THIS process, so sender and receiver share one clock and
 * the one-way latency (send -> server stores it -> receive) is measured without
 * clock skew. Run it from the laptop (loopback) and from a second machine on the
 * Wi-Fi to see the effect of the real network.
 *
 * Until Person 4's login is connected it logs in with the dev tokens of users 1
 * (sender) and 2 (receiver), so the conversation must have both: with the
 * server's dev data, conversation 1 is the direct chat of users 1 and 2.
 * Messages it sends are stored like any others: restart the server before a demo.
 */
import { performance } from "node:perf_hooks";
import { WebSocket } from "ws";
import type { Codec } from "../src/protocols/codec.js";
import { customCodec } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import { build, type ProtocolMessage } from "../src/protocols/message.js";
import { devToken } from "../src/storage/devAuthenticator.js";

const url = process.argv[2] ?? "ws://localhost:3000";
const count = Number(process.argv[3] ?? 200);
const size = Number(process.argv[4] ?? 64);
const mode = process.argv[5] ?? "sequential";
const protocol = process.argv[6] ?? "json";
const conversationId = Number(process.argv[7] ?? 1);
if (protocol !== "json" && protocol !== "custom") throw new Error('protocol must be "json" or "custom"');
const codec: Codec = protocol === "custom" ? customCodec : jsonCodec;

/** Decodes a frame in this run's protocol; the transport's JSON "connected" greeting is skipped. */
const decode = (data: unknown, isBinary: boolean): ProtocolMessage | undefined => {
  if (!isBinary && protocol === "custom") return undefined;
  const msg = codec.decode(isBinary ? (data as Buffer) : String(data));
  return msg;
};

/** Connects, logs in, and resolves once the offline sync is over. Older messages from the sync are ignored. */
const open = (userId: number) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once("error", reject);
    ws.once("open", () => ws.send(codec.encode(build.hello(devToken(userId)))));
    const waitForSync = (data: unknown, isBinary: boolean) => {
      let msg: ProtocolMessage | undefined;
      try {
        msg = decode(data, isBinary);
      } catch {
        return; // e.g. the JSON "connected" greeting, which is not a protocol message
      }
      if (msg?.type === "error") reject(new Error(`${msg.code}: ${msg.reason}`));
      if (msg?.type !== "sync_done") return;
      ws.off("message", waitForSync);
      resolve(ws);
    };
    ws.on("message", waitForSync);
  });

const sender = await open(1);
const receiver = await open(2);

const text = "x".repeat(Math.max(0, size));
const latencies: number[] = [];
// Send time of each message id, kept on this side so the timing does not add bytes to the message.
const sentAt = new Map<string, number>();
let bytesSent = 0;
let bytesReceived = 0;

sender.on("message", (data, isBinary) => {
  const msg = decode(data, isBinary);
  if (msg?.type === "error") throw new Error(`${msg.code}: ${msg.reason} (are users 1 and 2 in conversation ${conversationId}?)`);
});

const done = new Promise<void>((resolve) => {
  receiver.on("message", (data, isBinary) => {
    const msg = decode(data, isBinary);
    if (msg?.type !== "chat" || !sentAt.has(msg.id)) return;
    bytesReceived += (data as Buffer).length;
    latencies.push(performance.now() - sentAt.get(msg.id)!);
    if (latencies.length === count) resolve();
    else if (mode === "sequential") sendOne();
  });
});

function sendOne() {
  const message = build.chat(conversationId, text);
  sentAt.set(message.id, performance.now());
  const frame = codec.encode(message);
  bytesSent += Buffer.byteLength(frame);
  sender.send(frame);
}

const startedAt = performance.now();
if (mode === "burst") for (let i = 0; i < count; i++) sendOne();
else sendOne();
await done;
const elapsedS = (performance.now() - startedAt) / 1000;

const sorted = [...latencies].sort((a, b) => a - b);
const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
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
  "min (ms)": sorted[0]!.toFixed(3),
  "max (ms)": sorted[sorted.length - 1]!.toFixed(3),
  "throughput (msg/s)": (count / elapsedS).toFixed(0),
  "throughput (KB/s received)": (bytesReceived / 1024 / elapsedS).toFixed(1),
});
sender.close();
receiver.close();
