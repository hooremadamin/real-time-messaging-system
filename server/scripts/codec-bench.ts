/**
 * In-process comparison of the two protocols' codecs (Person 2). No network:
 * it measures only what the protocol itself costs.
 *
 *   npm run bench:codec -- [--iterations 10000] [--label name] [--out server/bench-results]
 *
 * For every message type (and chat at several text lengths, ASCII and Arabic) it
 * reports:
 *   - the exact encoded size in bytes: JSON (UTF-8 text frame) vs custom (binary
 *     frame), and how much smaller the custom one is in %;
 *   - encode and decode speed in operations per second, and a full round trip
 *     (encode + decode). Each is the median of 5 timed runs of N iterations, after
 *     a warm-up run so the JIT compiler has optimised the code.
 * Sizes are WebSocket payload bytes (no WebSocket, TCP or IP headers).
 *
 * The shared codecs from protocol/src are used, i.e. the same code the server and
 * the phone app run. Results go to <out>/codec-<label>.json and .csv.
 */
import path from "node:path";
import fs from "node:fs";
import { performance } from "node:perf_hooks";
import type { Codec } from "../../protocol/src/codec.js";
import { customCodec } from "../../protocol/src/customCodec.js";
import { jsonCodec } from "../../protocol/src/jsonCodec.js";
import { build, newMessageId, type ProtocolMessage } from "../../protocol/src/message.js";
import { fileSafe, isMainModule, makeText, readFlags, RESULTS_DIR } from "./latency-bench.js";

export interface CodecRow {
  message: string;
  jsonBytes: number;
  customBytes: number;
  /** How much smaller custom is than JSON, in % of the JSON size. */
  savingPct: number;
  json: { encodeOps: number; decodeOps: number; roundTripOps: number };
  custom: { encodeOps: number; decodeOps: number; roundTripOps: number };
}

export interface CodecBenchResult {
  label: string;
  startedAt: string;
  iterations: number;
  timedRuns: number;
  rows: CodecRow[];
}

/** A JWT-like login token of exactly 200 characters (header.payload.signature, base64url). */
function jwtLikeToken(): string {
  const header = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"; // {"alg":"HS256","typ":"JWT"}
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const chars = (n: number, seed: number) => Array.from({ length: n }, (_, i) => alphabet[(i * 31 + seed * 7) % 64]).join("");
  const signature = chars(43, 2); // HS256 signature: 32 bytes = 43 base64url characters
  const payload = chars(200 - header.length - signature.length - 2, 1);
  return `${header}.${payload}.${signature}`;
}

/** The messages compared, with realistic field values. */
export function sampleMessages(): { name: string; message: ProtocolMessage }[] {
  const list: { name: string; message: ProtocolMessage }[] = [
    { name: "hello (200-char JWT)", message: build.hello(jwtLikeToken(), 1_234) },
    { name: "hello_ok", message: build.helloOk(3, "custom", newMessageId()) },
  ];
  for (const size of [16, 64, 512, 4096]) {
    list.push({ name: `chat ${size} chars (client -> server)`, message: build.chat(7, makeText(size, 42, false)) });
  }
  for (const size of [16, 64, 512, 4096]) {
    list.push({ name: `chat ${size} chars Arabic (client -> server)`, message: build.chat(7, makeText(size, 42, true)) });
  }
  for (const size of [16, 64, 512, 4096]) {
    const stored = { id: newMessageId(), ts: Date.now(), conversationId: 7, seq: 123_456, from: 2, text: makeText(size, 42, false) };
    list.push({ name: `chat ${size} chars (server -> receiver)`, message: build.storedChat(stored) });
  }
  list.push(
    { name: "ack", message: build.ack(newMessageId(), 123_456) },
    { name: "delivered (client -> server)", message: build.delivered(7, 123_456) },
    { name: "delivered (server -> sender, with by)", message: build.delivered(7, 123_456, 3) },
    { name: "sync_done", message: build.syncDone(123_456) },
    { name: "error (with refId)", message: build.error("NOT_MEMBER", "you are not a member of conversation 7", newMessageId()) },
    { name: "ping", message: build.ping() },
    { name: "pong", message: build.pong(newMessageId()) },
  );
  return list;
}

const byteSize = (frame: string | Uint8Array) => (typeof frame === "string" ? Buffer.byteLength(frame) : frame.byteLength);

/** Keeps results alive so the JIT cannot skip the work being timed. */
let sink = 0;

/** Operations per second of `op`: median of `timedRuns` runs of `iterations` calls, after one warm-up run. */
function opsPerSecond(op: () => unknown, iterations: number, timedRuns: number): number {
  const once = () => {
    const start = performance.now();
    for (let i = 0; i < iterations; i++) {
      const out = op();
      if (out === undefined) sink++;
    }
    return performance.now() - start;
  };
  once(); // warm-up
  const times = Array.from({ length: timedRuns }, once).sort((a, b) => a - b);
  const median = times[Math.floor(times.length / 2)]!;
  return iterations / (median / 1000);
}

function measureCodec(codec: Codec, message: ProtocolMessage, iterations: number, timedRuns: number) {
  const frame = codec.encode(message);
  const encodeOps = opsPerSecond(() => codec.encode(message), iterations, timedRuns);
  const decodeOps = opsPerSecond(() => codec.decode(frame), iterations, timedRuns);
  // Round trip: the time of one encode plus one decode.
  const roundTripOps = 1 / (1 / encodeOps + 1 / decodeOps);
  return { encodeOps, decodeOps, roundTripOps };
}

export function runCodecBench(opts: { iterations?: number; label?: string; verbose?: boolean } = {}): CodecBenchResult {
  const iterations = opts.iterations ?? 10_000;
  const timedRuns = 5;
  const rows: CodecRow[] = [];
  for (const { name, message } of sampleMessages()) {
    // Both codecs must give back the same message, or the comparison would be meaningless.
    const back = customCodec.decode(customCodec.encode(message));
    if (JSON.stringify(back) !== JSON.stringify(jsonCodec.decode(jsonCodec.encode(message)))) {
      throw new Error(`the two codecs disagree on "${name}"`);
    }
    const jsonBytes = byteSize(jsonCodec.encode(message));
    const customBytes = byteSize(customCodec.encode(message));
    if (opts.verbose) process.stdout.write(`  ${name} ... `);
    rows.push({
      message: name,
      jsonBytes,
      customBytes,
      savingPct: ((jsonBytes - customBytes) / jsonBytes) * 100,
      json: measureCodec(jsonCodec, message, iterations, timedRuns),
      custom: measureCodec(customCodec, message, iterations, timedRuns),
    });
    if (opts.verbose) console.log("done");
  }
  if (sink < 0) console.log(sink);
  return { label: opts.label ?? "", startedAt: new Date().toISOString(), iterations, timedRuns, rows };
}

const k = (ops: number) => Math.round(ops).toLocaleString("en-US");

export function printCodecTable(result: CodecBenchResult): void {
  console.table(
    result.rows.map((r) => ({
      message: r.message,
      "JSON B": r.jsonBytes,
      "custom B": r.customBytes,
      "saving %": r.savingPct.toFixed(1),
      "JSON enc/s": k(r.json.encodeOps),
      "custom enc/s": k(r.custom.encodeOps),
      "JSON dec/s": k(r.json.decodeOps),
      "custom dec/s": k(r.custom.decodeOps),
      "JSON enc+dec/s": k(r.json.roundTripOps),
      "custom enc+dec/s": k(r.custom.roundTripOps),
    })),
  );
}

export function codecCsv(result: CodecBenchResult): string {
  const head = "message,json_bytes,custom_bytes,saving_pct,json_encode_ops,json_decode_ops,json_roundtrip_ops,custom_encode_ops,custom_decode_ops,custom_roundtrip_ops";
  const lines = result.rows.map((r) =>
    [
      JSON.stringify(r.message),
      r.jsonBytes,
      r.customBytes,
      r.savingPct.toFixed(2),
      ...[r.json, r.custom].flatMap((c) => [c.encodeOps, c.decodeOps, c.roundTripOps].map((n) => n.toFixed(0))),
    ].join(","),
  );
  return [head, ...lines].join("\n") + "\n";
}

/** Writes `<base>.json` and `<base>.csv` into `dir`. Returns the two paths. */
export function writeCodecResults(result: CodecBenchResult, dir: string, base: string): string[] {
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, `${base}.json`);
  const csvPath = path.join(dir, `${base}.csv`);
  fs.writeFileSync(jsonPath, JSON.stringify(result, null, 1));
  fs.writeFileSync(csvPath, codecCsv(result));
  return [jsonPath, csvPath];
}

function main() {
  const flags = readFlags(process.argv.slice(2));
  for (const name of flags.keys()) if (!["iterations", "label", "out"].includes(name)) throw new Error(`unknown flag --${name}`);
  const iterations = Number(flags.get("iterations")?.at(-1) ?? 10_000);
  if (!Number.isInteger(iterations) || iterations < 1) throw new Error("--iterations must be a whole number");
  const label = flags.get("label")?.at(-1) ?? "";
  const outDir = path.resolve(flags.get("out")?.at(-1) ?? RESULTS_DIR);

  console.log(`Codec benchmark: ${iterations} iterations per timed run, median of 5 runs (Node ${process.version})`);
  const result = runCodecBench({ iterations, label, verbose: true });
  printCodecTable(result);
  const files = writeCodecResults(result, outDir, `codec-${fileSafe(label)}`);
  console.log(`Results written to:\n  ${files.join("\n  ")}`);
}

if (isMainModule(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`Codec benchmark failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
