/**
 * End-to-end latency + throughput benchmark of the two protocols (Person 2,
 * built on Person 1's original latency script).
 *
 *   npm run bench -- [flags]            (or: npx tsx scripts/latency-bench.ts [flags])
 *
 * FLAGS (all optional)
 *   --url ws://localhost:3000       server to test
 *   --protocol json|custom|both     protocol(s) to compare (default both)
 *   --sizes 16,64,512,4096          chat text lengths in characters
 *   --count 200                     chat messages per run
 *   --runs 10                       repeated runs (trials) per configuration
 *   --mode sequential|burst|both    sequential: send the next message only when the previous one
 *                                   was received by every receiver and acked -> latency.
 *                                   burst: send all messages at once -> throughput. (default both)
 *   --receivers 1                   1 = direct chat, user 1 -> user 2 (conversation 1)
 *                                   3 = group chat 7, user 1 -> users 2, 3 and 4
 *                                   "1,3" runs both
 *   --warmup 20                     unmeasured messages sent once per configuration first
 *   --arabic                        Arabic text instead of ASCII, so the cost of multi-byte
 *                                   UTF-8 characters shows (same character count, more bytes)
 *   --login alice,bob               log in as these two real accounts (database mode): the first
 *   --password <password>           sends, the second receives, in their direct chat (opened if
 *                                   needed). Only with --receivers 1.
 *   --token-for 2=<token>           login token of a user (repeat the flag per user)
 *   --tokens '{"1":"..","2":".."}'  all tokens at once as JSON
 *                                   (default: the dev tokens "dev-1".."dev-4"; use these flags
 *                                   once Person 4's JWT login is connected)
 *   --timeout 30000                 a run that is not finished after this many ms fails
 *   --out server/bench-results      folder for the results (raw samples JSON + summary CSV)
 *   --label wifi-near               free text saved with the results and used in the file names
 *
 * WHAT IS MEASURED, per configuration (protocol x receivers x size x mode) and per run:
 *   - latency (ms): from just before the sender writes the frame until EVERY receiver has
 *     decoded it (the slowest receiver counts); also recorded per receiver, and the
 *     send -> ack time of the sender
 *   - avg / p50 / p95 / min / max of the latency
 *   - throughput: messages per second and KB per second of chat frames received
 *   - average chat frame size sent and received, plus the frames reliability adds:
 *     the ack to the sender and the delivered receipts (receiver -> server and the
 *     server's copy to the sender). Sizes are WebSocket payload bytes, without the
 *     2-14 bytes of WebSocket frame header and without TCP/IP headers.
 * The console shows mean +- standard deviation across the runs.
 *
 * All clients run in THIS process, so senders and receivers share one clock and the
 * one-way latency is measured without clock skew. Run it from the laptop (loopback)
 * and from a second machine on the Wi-Fi to see the effect of the real network.
 * Nothing is turned off on the server: messages are stored, acked and receipts are
 * forwarded exactly as for the phones. The messages are stored like any others, so
 * restart the server before a demo (or use `npm run bench:all`, which starts its own).
 */
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import type { Codec } from "../src/protocols/codec.js";
import { customCodec } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import { build, type ProtocolMessage, type ProtocolName } from "../src/protocols/message.js";
import { devToken } from "../src/storage/devAuthenticator.js";

export type Mode = "sequential" | "burst";
export type ReceiverCount = 1 | 3;

export interface LatencyBenchOptions {
  url: string;
  protocols: ProtocolName[];
  sizes: number[];
  count: number;
  runs: number;
  modes: Mode[];
  receivers: ReceiverCount[];
  warmup: number;
  arabic: boolean;
  /** Login token per user id; users without one log in with their dev token. */
  tokens: Record<number, string>;
  timeoutMs: number;
  label: string;
  /** Print progress lines while running. */
  verbose: boolean;
}

export const defaultLatencyOptions: LatencyBenchOptions = {
  url: "ws://localhost:3000",
  protocols: ["json", "custom"],
  sizes: [16, 64, 512, 4096],
  count: 200,
  runs: 10,
  modes: ["sequential", "burst"],
  receivers: [1],
  warmup: 20,
  arabic: false,
  tokens: {},
  timeoutMs: 30_000,
  label: "",
  verbose: true,
};

/** The users and conversation of each receiver setup, from the server's dev data (MemoryStore.seedDev). */
const SETUPS: Record<ReceiverCount, { conversationId: number; sender: number; receivers: number[] }> = {
  1: { conversationId: 1, sender: 1, receivers: [2] }, // direct chat of users 1 and 2
  3: { conversationId: 7, sender: 1, receivers: [2, 3, 4] }, // group of users 1..4
};

/** avg / p50 / p95 / min / max of a list of samples. */
export interface Summary {
  avg: number;
  p50: number;
  p95: number;
  min: number;
  max: number;
}

/** What one run measured. */
export interface RunResult {
  run: number;
  elapsedMs: number;
  latency: Summary; // send -> received by every receiver
  latencyByReceiver: Record<number, Summary>;
  ackLatency: Summary; // send -> ack at the sender
  msgPerSec: number;
  kbPerSec: number; // chat payload bytes received by all receivers, per second
  chatBytesSent: number; // average per message
  chatBytesReceived: number; // average per received copy
  ackBytes: number; // average per ack
  deliveredBytesSent: number; // average per receipt a receiver sends
  deliveredBytesReceived: number; // average per receipt the sender gets
  /** Raw samples (ms): end-to-end, per receiver and ack. */
  samples: { latency: number[]; byReceiver: Record<number, number[]>; ack: number[] };
}

export interface ConfigResult {
  protocol: ProtocolName;
  receivers: ReceiverCount;
  size: number;
  mode: Mode;
  arabic: boolean;
  count: number;
  runs: RunResult[];
}

export interface LatencyBenchResult {
  label: string;
  url: string;
  startedAt: string;
  options: Omit<LatencyBenchOptions, "tokens" | "verbose">;
  configs: ConfigResult[];
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const codecOf = (protocol: ProtocolName): Codec => (protocol === "custom" ? customCodec : jsonCodec);

export function summarize(samples: number[]): Summary {
  const sorted = [...samples].sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
  const avg = sorted.reduce((s, v) => s + v, 0) / Math.max(1, sorted.length);
  return { avg, p50: pct(0.5), p95: pct(0.95), min: sorted[0] ?? 0, max: sorted[sorted.length - 1] ?? 0 };
}

export function meanStd(values: number[]): { mean: number; std: number } {
  const mean = values.reduce((s, v) => s + v, 0) / Math.max(1, values.length);
  const variance = values.length > 1 ? values.reduce((s, v) => s + (v - mean) ** 2, 0) / (values.length - 1) : 0;
  return { mean, std: Math.sqrt(variance) };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

const ASCII_FILL = "the quick brown fox jumps over the lazy dog ";
const ARABIC_FILL = "مرحبا بالعالم هذه رسالة تجريبية ";

/** A unique (numbered) text of exactly `length` characters. */
export function makeText(length: number, n: number, arabic: boolean): string {
  const fill = arabic ? ARABIC_FILL : ASCII_FILL;
  let text = `#${n} `;
  while (text.length < length) text += fill;
  return text.slice(0, length);
}

/** Decodes a frame in `codec`; undefined for anything else (e.g. the transport's JSON "connected" greeting). */
function decodeFrame(codec: Codec, data: unknown, isBinary: boolean): ProtocolMessage | undefined {
  if (isBinary !== (codec === customCodec)) return undefined; // a frame of the other kind
  try {
    return codec.decode(isBinary ? (data as Buffer) : String(data));
  } catch {
    return undefined; // the "connected" greeting is not a protocol message
  }
}

// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

/** Highest seq seen so far, sent as `since` so a new connection is not sent old benchmark messages again. */
let highestSeq = 0;

/** Starts `since` from 0 again: call it after switching to a new (empty) server. */
export function forgetSeenMessages(): void {
  highestSeq = 0;
}

/** Connects, logs in, and resolves once the offline sync is over. */
function login(url: string, codec: Codec, token: string, timeoutMs: number): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error(`login to ${url} timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    const fail = (error: Error) => {
      clearTimeout(timer);
      ws.terminate();
      reject(error);
    };
    ws.once("error", fail);
    ws.once("open", () => ws.send(codec.encode(build.hello(token, highestSeq))));
    const waitForSync = (data: unknown, isBinary: boolean) => {
      const msg = decodeFrame(codec, data, isBinary);
      if (msg?.type === "chat" && msg.seq) highestSeq = Math.max(highestSeq, msg.seq);
      if (msg?.type === "error") fail(new Error(`login refused: ${msg.code}: ${msg.reason}`));
      if (msg?.type !== "sync_done") return;
      clearTimeout(timer);
      ws.off("message", waitForSync);
      ws.off("error", fail);
      resolve(ws);
    };
    ws.on("message", waitForSync);
  });
}

/** Closes a socket and waits for the closing handshake (at most 2 s). */
function closeSocket(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      ws.terminate();
      resolve();
    }, 2000);
    ws.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    ws.close(1000, "benchmark done");
  });
}

// ---------------------------------------------------------------------------
// One run
// ---------------------------------------------------------------------------

interface RunParams {
  codec: Codec;
  conversationId: number;
  sender: WebSocket;
  receivers: { userId: number; ws: WebSocket }[];
  texts: string[];
  mode: Mode;
  timeoutMs: number;
}

/** Sends `texts` from the sender and measures until every message is acked, received by everyone, and every receipt is back. */
function measureRun({ codec, conversationId, sender, receivers, texts, mode, timeoutMs }: RunParams): Promise<Omit<RunResult, "run">> {
  const count = texts.length;
  const receiverIds = receivers.map((r) => r.userId);

  const sentAt = new Map<string, number>(); // message id -> send time, kept here so timing adds no bytes
  const receivedBy = new Map<string, number>(); // message id -> how many receivers have it
  const acked = new Set<string>();
  const latency: number[] = [];
  const ackLatency: number[] = [];
  const byReceiver: Record<number, number[]> = Object.fromEntries(receiverIds.map((id) => [id, []]));
  let finished = 0;
  let next = 0;
  let lastFinishAt = 0;
  let receiptsAtSender = 0;
  const bytes = { chatSent: 0, chatReceived: 0, ack: 0, deliveredSent: 0, deliveredReceived: 0, deliveredReceivedCount: 0 };
  const lastReceivedAt = new Map<string, number>();

  return new Promise((resolve, reject) => {
    const listeners: [WebSocket, (data: unknown, isBinary: boolean) => void][] = [];
    const listen = (ws: WebSocket, fn: (data: unknown, isBinary: boolean) => void) => {
      ws.on("message", fn);
      listeners.push([ws, fn]);
    };
    const cleanup = () => {
      clearTimeout(timer);
      for (const [ws, fn] of listeners) ws.off("message", fn);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `run timed out after ${timeoutMs} ms: ${finished}/${count} messages acked and received by all, ` +
            `${receiptsAtSender}/${count * receivers.length} receipts back at the sender`,
        ),
      );
    }, timeoutMs);

    const sendOne = () => {
      const message = build.chat(conversationId, texts[next++]!);
      const frame = codec.encode(message);
      bytes.chatSent += Buffer.byteLength(frame);
      sentAt.set(message.id, performance.now());
      sender.send(frame);
    };

    const maybeDone = () => {
      if (finished < count || receiptsAtSender < count * receivers.length) return;
      cleanup();
      const elapsedMs = lastFinishAt - startedAt;
      const copies = count * receivers.length;
      resolve({
        elapsedMs,
        latency: summarize(latency),
        latencyByReceiver: Object.fromEntries(receiverIds.map((id) => [id, summarize(byReceiver[id]!)])),
        ackLatency: summarize(ackLatency),
        msgPerSec: count / (elapsedMs / 1000),
        kbPerSec: bytes.chatReceived / 1024 / (elapsedMs / 1000),
        chatBytesSent: bytes.chatSent / count,
        chatBytesReceived: bytes.chatReceived / copies,
        ackBytes: bytes.ack / count,
        deliveredBytesSent: bytes.deliveredSent / copies,
        deliveredBytesReceived: bytes.deliveredReceivedCount ? bytes.deliveredReceived / bytes.deliveredReceivedCount : 0,
        samples: {
          latency: latency.map(round3),
          byReceiver: Object.fromEntries(receiverIds.map((id) => [id, byReceiver[id]!.map(round3)])),
          ack: ackLatency.map(round3),
        },
      });
    };

    /** A message is finished when it is acked AND every receiver has it. */
    const maybeFinish = (id: string) => {
      if (!acked.has(id) || receivedBy.get(id) !== receivers.length) return;
      finished++;
      lastFinishAt = performance.now();
      latency.push(lastReceivedAt.get(id)! - sentAt.get(id)!);
      if (mode === "sequential" && next < count) sendOne();
      maybeDone();
    };

    listen(sender, (data, isBinary) => {
      const msg = decodeFrame(codec, data, isBinary);
      if (!msg) return;
      if (msg.type === "error") {
        cleanup();
        reject(new Error(`server error to the sender: ${msg.code}: ${msg.reason} (are the users in conversation ${conversationId}?)`));
      } else if (msg.type === "ack" && sentAt.has(msg.ackId) && !acked.has(msg.ackId)) {
        bytes.ack += (data as Buffer).length;
        ackLatency.push(performance.now() - sentAt.get(msg.ackId)!);
        highestSeq = Math.max(highestSeq, msg.seq);
        acked.add(msg.ackId);
        maybeFinish(msg.ackId);
      } else if (msg.type === "delivered" && msg.conversationId === conversationId && receiverIds.includes(msg.by ?? -1)) {
        bytes.deliveredReceived += (data as Buffer).length;
        bytes.deliveredReceivedCount++;
        receiptsAtSender++;
        maybeDone();
      }
    });

    for (const { userId, ws } of receivers) {
      listen(ws, (data, isBinary) => {
        const msg = decodeFrame(codec, data, isBinary);
        if (msg?.type === "error") {
          cleanup();
          reject(new Error(`server error to receiver ${userId}: ${msg.code}: ${msg.reason}`));
          return;
        }
        if (msg?.type !== "chat" || !sentAt.has(msg.id) || msg.seq === undefined) return;
        const now = performance.now();
        bytes.chatReceived += (data as Buffer).length;
        byReceiver[userId]!.push(now - sentAt.get(msg.id)!);
        lastReceivedAt.set(msg.id, now);
        receivedBy.set(msg.id, (receivedBy.get(msg.id) ?? 0) + 1);
        // Like the phone app: a delivered receipt for every message that arrives live.
        const receipt = codec.encode(build.delivered(conversationId, msg.seq));
        bytes.deliveredSent += Buffer.byteLength(receipt);
        ws.send(receipt);
        maybeFinish(msg.id);
      });
    }

    const startedAt = performance.now();
    if (mode === "burst") while (next < count) sendOne();
    else sendOne();
  });
}

// ---------------------------------------------------------------------------
// The whole benchmark
// ---------------------------------------------------------------------------

const tokenFor = (opts: LatencyBenchOptions, userId: number) => opts.tokens[userId] ?? devToken(userId);

/**
 * Database mode: logs in as two real accounts over HTTP, opens their direct chat and
 * makes the 1-receiver setup use them (sender = first, receiver = second).
 */
export async function useRealUsers(opts: LatencyBenchOptions, usernames: string[], password: string): Promise<void> {
  if (usernames.length !== 2) throw new Error("--login needs exactly two usernames, e.g. --login alice,bob");
  if (opts.receivers.some((r) => r !== 1)) throw new Error("--login works with --receivers 1 only");
  const base = opts.url.replace(/^ws(s?):/, "http$1:").replace(/\/ws\/?$/, "").replace(/\/$/, "");
  const post = async (pathName: string, body: unknown, token?: string) => {
    const res = await fetch(`${base}${pathName}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${pathName} answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res.json() as Promise<any>;
  };
  const logins = [];
  for (const username of usernames) {
    const r = await post("/api/auth/login", { username, password });
    logins.push({ id: Number(r.user.id), token: String(r.token) });
  }
  const [sender, receiver] = logins as [{ id: number; token: string }, { id: number; token: string }];
  const chat = await post("/api/conversations/direct", { userId: receiver.id }, sender.token);
  SETUPS[1] = { conversationId: Number(chat.conversation.id), sender: sender.id, receivers: [receiver.id] };
  opts.tokens[sender.id] = sender.token;
  opts.tokens[receiver.id] = receiver.token;
}

/** Runs one configuration: opens the sockets, warms up, does `runs` measured runs, closes the sockets. */
export async function runConfig(
  opts: LatencyBenchOptions,
  protocol: ProtocolName,
  receiverCount: ReceiverCount,
  size: number,
  mode: Mode,
): Promise<ConfigResult> {
  const codec = codecOf(protocol);
  const setup = SETUPS[receiverCount];
  const sender = await login(opts.url, codec, tokenFor(opts, setup.sender), opts.timeoutMs);
  const receivers: { userId: number; ws: WebSocket }[] = [];
  try {
    for (const userId of setup.receivers) {
      receivers.push({ userId, ws: await login(opts.url, codec, tokenFor(opts, userId), opts.timeoutMs) });
    }
    const params = { codec, conversationId: setup.conversationId, sender, receivers, mode, timeoutMs: opts.timeoutMs };
    if (opts.warmup > 0) {
      const texts = Array.from({ length: opts.warmup }, (_, i) => makeText(size, i, opts.arabic));
      await measureRun({ ...params, texts });
    }
    const runs: RunResult[] = [];
    for (let run = 1; run <= opts.runs; run++) {
      const texts = Array.from({ length: opts.count }, (_, i) => makeText(size, run * 100_000 + i, opts.arabic));
      runs.push({ run, ...(await measureRun({ ...params, texts })) });
    }
    return { protocol, receivers: receiverCount, size, mode, arabic: opts.arabic, count: opts.count, runs };
  } finally {
    await Promise.all([sender, ...receivers.map((r) => r.ws)].map(closeSocket));
  }
}

/** Every configuration of the options, in the order they are run and reported. */
export function configurations(opts: LatencyBenchOptions) {
  const list: { protocol: ProtocolName; receivers: ReceiverCount; size: number; mode: Mode }[] = [];
  for (const receivers of opts.receivers)
    for (const mode of opts.modes)
      for (const size of opts.sizes) for (const protocol of opts.protocols) list.push({ protocol, receivers, size, mode });
  return list;
}

const configName = (c: { protocol: string; receivers: number; size: number; mode: string }) =>
  `${c.protocol} ${c.mode} ${c.size} chars -> ${c.receivers} receiver${c.receivers > 1 ? "s" : ""}`;

/** Runs every configuration against the server at `opts.url`. */
export async function runLatencyBench(partial: Partial<LatencyBenchOptions> = {}): Promise<LatencyBenchResult> {
  const opts = { ...defaultLatencyOptions, ...partial };
  const result = newResult(opts);
  for (const c of configurations(opts)) {
    if (opts.verbose) process.stdout.write(`  ${configName(c)} ... `);
    const config = await runConfig(opts, c.protocol, c.receivers, c.size, c.mode);
    if (opts.verbose) console.log(`${meanStd(config.runs.map((r) => r.latency.avg)).mean.toFixed(3)} ms avg`);
    result.configs.push(config);
  }
  return result;
}

/** An empty result for these options; runLatencyBench and bench-all fill in `configs`. */
export function newResult(opts: LatencyBenchOptions): LatencyBenchResult {
  const { tokens: _tokens, verbose: _verbose, ...options } = opts;
  return { label: opts.label, url: opts.url, startedAt: new Date().toISOString(), options, configs: [] };
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

/** The metrics reported per configuration, as mean and standard deviation across its runs. */
export const METRICS: { key: string; label: string; digits: number; get: (r: RunResult) => number }[] = [
  { key: "latency_avg_ms", label: "avg ms", digits: 3, get: (r) => r.latency.avg },
  { key: "latency_p50_ms", label: "p50 ms", digits: 3, get: (r) => r.latency.p50 },
  { key: "latency_p95_ms", label: "p95 ms", digits: 3, get: (r) => r.latency.p95 },
  { key: "latency_min_ms", label: "min ms", digits: 3, get: (r) => r.latency.min },
  { key: "latency_max_ms", label: "max ms", digits: 3, get: (r) => r.latency.max },
  { key: "ack_avg_ms", label: "ack ms", digits: 3, get: (r) => r.ackLatency.avg },
  { key: "throughput_msg_s", label: "msg/s", digits: 0, get: (r) => r.msgPerSec },
  { key: "throughput_kb_s", label: "KB/s", digits: 1, get: (r) => r.kbPerSec },
  { key: "chat_bytes_sent", label: "chat sent B", digits: 1, get: (r) => r.chatBytesSent },
  { key: "chat_bytes_received", label: "chat recv B", digits: 1, get: (r) => r.chatBytesReceived },
  { key: "ack_bytes", label: "ack B", digits: 1, get: (r) => r.ackBytes },
  { key: "delivered_bytes_sent", label: "rcpt sent B", digits: 1, get: (r) => r.deliveredBytesSent },
  { key: "delivered_bytes_received", label: "rcpt recv B", digits: 1, get: (r) => r.deliveredBytesReceived },
];

const SIZE_METRICS = new Set(["chat_bytes_sent", "chat_bytes_received", "ack_bytes", "delivered_bytes_sent", "delivered_bytes_received"]);

export function configStats(config: ConfigResult) {
  return Object.fromEntries(METRICS.map((m) => [m.key, meanStd(config.runs.map(m.get))]));
}

/** Prints one row per configuration: mean +- stddev across runs. */
export function printTable(result: LatencyBenchResult): void {
  const rows = result.configs.map((c) => {
    const stats = configStats(c);
    const row: Record<string, string | number> = { protocol: c.protocol, mode: c.mode, chars: c.size, rcv: c.receivers };
    for (const m of METRICS) {
      const { mean, std } = stats[m.key]!;
      // Frame sizes do not vary between runs, so their +- 0 is left out.
      row[m.label] = SIZE_METRICS.has(m.key) ? mean.toFixed(m.digits) : `${mean.toFixed(m.digits)} ± ${std.toFixed(m.digits)}`;
    }
    return row;
  });
  console.table(rows);
}

/** CSV: one line per configuration with mean and stddev of every metric. */
export function toCsv(result: LatencyBenchResult): string {
  const head = ["label", "protocol", "mode", "text_chars", "arabic", "receivers", "messages_per_run", "runs"];
  for (const m of METRICS) head.push(`${m.key}_mean`, `${m.key}_std`);
  const lines = [head.join(",")];
  for (const c of result.configs) {
    const stats = configStats(c);
    const cells: (string | number)[] = [JSON.stringify(result.label), c.protocol, c.mode, c.size, String(c.arabic), c.receivers, c.count, c.runs.length];
    for (const m of METRICS) cells.push(stats[m.key]!.mean.toFixed(4), stats[m.key]!.std.toFixed(4));
    lines.push(cells.join(","));
  }
  return lines.join("\n") + "\n";
}

/** Writes `<base>.json` (every raw sample) and `<base>.csv` (summary) into `dir`. Returns the two paths. */
export function writeResults(result: LatencyBenchResult, dir: string, base: string): string[] {
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, `${base}.json`);
  const csvPath = path.join(dir, `${base}.csv`);
  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 1));
  fs.writeFileSync(csvPath, toCsv(result));
  return [jsonPath, csvPath];
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

/** Reads `--name value` flags (and bare `--name` switches) into a map; repeated flags keep every value. */
export function readFlags(argv: string[], switches: string[] = []): Map<string, string[]> {
  const flags = new Map<string, string[]>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) throw new Error(`unexpected argument "${arg}" (flags look like --count 200)`);
    let name = arg.slice(2);
    let value: string;
    const eq = name.indexOf("=");
    if (eq >= 0) [name, value] = [name.slice(0, eq), name.slice(eq + 1)];
    else if (switches.includes(name)) value = "true";
    else {
      if (i + 1 >= argv.length) throw new Error(`--${name} needs a value`);
      value = argv[++i]!;
    }
    flags.set(name, [...(flags.get(name) ?? []), value]);
  }
  return flags;
}

const numberList = (s: string) =>
  s.split(",").map((part) => {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0) throw new Error(`"${part}" is not a whole number`);
    return n;
  });

function oneOf<T extends string>(value: string, allowed: readonly T[], both: readonly T[], name: string): T[] {
  if (value === "both") return [...both];
  const list = value.split(",");
  for (const v of list) if (!allowed.includes(v as T)) throw new Error(`--${name} must be ${[...allowed, "both"].join(" | ")}`);
  return list as T[];
}

/** Turns the flags shared by latency-bench and bench-all into options. Unknown flags are an error. */
export function parseLatencyFlags(flags: Map<string, string[]>, extraAllowed: string[] = []): Partial<LatencyBenchOptions> {
  const known = ["url", "protocol", "sizes", "count", "runs", "mode", "receivers", "warmup", "arabic", "token-for", "tokens", "timeout", "out", "label"];
  for (const name of flags.keys()) if (![...known, ...extraAllowed].includes(name)) throw new Error(`unknown flag --${name}`);
  const last = (name: string) => flags.get(name)?.at(-1);
  const opts: Partial<LatencyBenchOptions> = {};
  const positive = (name: string) => {
    const n = Number(last(name));
    if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} must be a whole number`);
    return n;
  };

  if (last("url")) opts.url = last("url")!;
  if (last("protocol")) opts.protocols = oneOf(last("protocol")!, ["json", "custom"] as const, ["json", "custom"] as const, "protocol");
  if (last("mode")) opts.modes = oneOf(last("mode")!, ["sequential", "burst"] as const, ["sequential", "burst"] as const, "mode");
  if (last("sizes")) opts.sizes = numberList(last("sizes")!);
  if (last("count")) opts.count = Math.max(1, positive("count"));
  if (last("runs")) opts.runs = Math.max(1, positive("runs"));
  if (last("warmup")) opts.warmup = positive("warmup");
  if (last("timeout")) opts.timeoutMs = Math.max(1, positive("timeout"));
  if (last("label")) opts.label = last("label")!;
  if (last("arabic")) opts.arabic = last("arabic") !== "false";
  if (last("receivers")) {
    const list = numberList(last("receivers")!);
    for (const n of list) if (n !== 1 && n !== 3) throw new Error("--receivers must be 1, 3 or 1,3");
    opts.receivers = list as ReceiverCount[];
  }

  const tokens: Record<number, string> = {};
  if (last("tokens")) Object.assign(tokens, JSON.parse(last("tokens")!));
  for (const pair of flags.get("token-for") ?? []) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw new Error('--token-for looks like --token-for 2=<token>');
    tokens[Number(pair.slice(0, eq))] = pair.slice(eq + 1);
  }
  opts.tokens = tokens;
  return opts;
}

/** Whether the file with this import.meta.url was started from the command line (not imported). */
export const isMainModule = (metaUrl: string): boolean =>
  !!process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(metaUrl).toLowerCase();

const here = path.dirname(fileURLToPath(import.meta.url));
export const RESULTS_DIR = path.resolve(here, "../bench-results");

/** A label safe to use in a file name. */
export const fileSafe = (label: string) => label.replace(/[^A-Za-z0-9._-]+/g, "-") || "latest";

async function main() {
  const flags = readFlags(process.argv.slice(2), ["arabic"]);
  const opts: LatencyBenchOptions = { ...defaultLatencyOptions, ...parseLatencyFlags(flags, ["login", "password"]) };
  const loginNames = flags.get("login")?.at(-1);
  if (loginNames) {
    await useRealUsers(opts, loginNames.split(","), flags.get("password")?.at(-1) ?? "");
    console.log(`Logged in as ${loginNames} (database mode), chat ${SETUPS[1].conversationId}`);
  }
  const outDir = path.resolve(flags.get("out")?.at(-1) ?? RESULTS_DIR);

  console.log(
    `Latency benchmark against ${opts.url}: ${opts.protocols.join("+")}, sizes ${opts.sizes.join(",")}, ` +
      `${opts.count} messages x ${opts.runs} runs, ${opts.modes.join("+")}, receivers ${opts.receivers.join(",")}` +
      `${opts.arabic ? ", Arabic text" : ""}`,
  );
  const result = await runLatencyBench(opts);
  printTable(result);
  const files = writeResults(result, outDir, `latency-${fileSafe(opts.label)}`);
  console.log(`Results written to:\n  ${files.join("\n  ")}`);
}

// Run only when started from the command line, not when bench-all imports this file.
if (isMainModule(import.meta.url)) {
  main().catch((error) => {
    console.error(`Benchmark failed: ${(error as Error).message}`);
    process.exit(1);
  });
}
