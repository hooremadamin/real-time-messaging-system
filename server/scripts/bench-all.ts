/**
 * The full protocol comparison in one command (Person 2).
 *
 *   npm run bench:all -- [--runs 10] [--count 200] [--label laptop-loopback] [--sizes 16,64,512,4096]
 *                        [--warmup 20] [--arabic] [--timeout 30000] [--iterations 10000]
 *
 * 1. Starts the real server in THIS process on a free port (same code as
 *    `npm run dev`: in-memory store with the dev users and conversations, dev login).
 * 2. Runs the latency/throughput matrix against it over loopback:
 *    both protocols x text sizes x sequential + burst x 1 and 3 receivers.
 *    A FRESH server is started for every configuration, so messages stored by
 *    earlier configurations cannot make later ones slower (or faster).
 * 3. Runs the in-process codec benchmark (scripts/codec-bench.ts).
 * 4. Writes everything into server/bench-results/<label>/
 *      latency.json  every raw sample      latency.csv  mean and stddev per configuration
 *      codec.json    codec measurements    codec.csv
 *      summary.md    the tables below, ready to paste into the docs
 *    and prints the markdown summary.
 *
 * To measure over the real Wi-Fi, start the server on the laptop and run
 * `npm run bench -- --url ws://<laptop-ip>:3000 ...` from a second machine instead.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../src/app.js";
import { createProtocolHandler } from "../src/messaging/protocolHandler.js";
import { devAuthenticator } from "../src/storage/devAuthenticator.js";
import { MemoryStore } from "../src/storage/memoryStore.js";
import { printCodecTable, runCodecBench, writeCodecResults, type CodecBenchResult } from "./codec-bench.js";
import {
  configStats,
  configurations,
  defaultLatencyOptions,
  fileSafe,
  forgetSeenMessages,
  newResult,
  parseLatencyFlags,
  printTable,
  readFlags,
  RESULTS_DIR,
  runConfig,
  writeResults,
  type LatencyBenchOptions,
  type LatencyBenchResult,
} from "./latency-bench.js";

/** Starts a fresh server with the dev data on a free port. */
async function freshServer() {
  const store = new MemoryStore();
  store.seedDev(4);
  return startServer({ port: 0 }, createProtocolHandler({ store, auth: devAuthenticator }));
}

/** Hides the server's "[+] connected" / "[-] disconnected" lines, which would flood the output. */
function quietConnectionLogs(): void {
  const log = console.log.bind(console);
  console.log = (...args: unknown[]) => {
    if (typeof args[0] === "string" && /^\[[+-]\] /.test(args[0])) return;
    log(...args);
  };
}

const pm = (mean: number, std: number, digits: number) => `${mean.toFixed(digits)} ± ${std.toFixed(digits)}`;

/** The markdown summary: setup, latency/throughput table, codec table. */
function markdownSummary(latency: LatencyBenchResult, codec: CodecBenchResult): string {
  const o = latency.options;
  const lines: string[] = [];
  lines.push(`## Protocol comparison: ${latency.label}`);
  lines.push("");
  lines.push(
    `Measured ${latency.startedAt.slice(0, 10)} on ${os.cpus()[0]?.model.trim() ?? "unknown CPU"}, ${os.platform()} ${os.release()}, Node ${process.version}. ` +
      `Server and clients in one process over loopback (no real network). A fresh server (in-memory store) for every configuration. ` +
      `${o.count} messages per run, ${o.runs} runs per configuration (after ${o.warmup} warm-up messages), ` +
      `${o.arabic ? "Arabic" : "ASCII"} text. Values are mean ± standard deviation across runs. ` +
      `Latency = send until received by every receiver. Sizes are WebSocket payload bytes (no WebSocket/TCP/IP headers).`,
  );
  lines.push("");
  lines.push("| receivers | mode | text chars | protocol | avg latency (ms) | p95 (ms) | throughput (msg/s) | chat frame sent (B) | chat frame received (B) | ack (B) | receipt sent / forwarded (B) |");
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const c of latency.configs) {
    const s = configStats(c);
    lines.push(
      `| ${c.receivers} | ${c.mode} | ${c.size} | ${c.protocol} | ${pm(s.latency_avg_ms!.mean, s.latency_avg_ms!.std, 3)} | ` +
        `${pm(s.latency_p95_ms!.mean, s.latency_p95_ms!.std, 3)} | ${pm(s.throughput_msg_s!.mean, s.throughput_msg_s!.std, 0)} | ` +
        `${s.chat_bytes_sent!.mean.toFixed(0)} | ${s.chat_bytes_received!.mean.toFixed(0)} | ${s.ack_bytes!.mean.toFixed(0)} | ` +
        `${s.delivered_bytes_sent!.mean.toFixed(0)} / ${s.delivered_bytes_received!.mean.toFixed(0)} |`,
    );
  }
  lines.push("");
  lines.push(`### Codec only (no network): encoded size and speed`);
  lines.push("");
  lines.push(`Encode + decode operations per second, median of ${codec.timedRuns} runs of ${codec.iterations} iterations after a warm-up.`);
  lines.push("");
  lines.push("| message | JSON (B) | custom (B) | custom saves | JSON enc+dec/s | custom enc+dec/s |");
  lines.push("|---|---|---|---|---|---|");
  for (const r of codec.rows) {
    lines.push(
      `| ${r.message} | ${r.jsonBytes} | ${r.customBytes} | ${r.savingPct.toFixed(1)} % | ` +
        `${Math.round(r.json.roundTripOps).toLocaleString("en-US")} | ${Math.round(r.custom.roundTripOps).toLocaleString("en-US")} |`,
    );
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const flags = readFlags(process.argv.slice(2), ["arabic"]);
  const parsed = parseLatencyFlags(flags, ["iterations"]);
  for (const name of ["url", "protocol", "mode", "receivers", "out"]) {
    if (flags.has(name)) throw new Error(`--${name} is not used by bench-all (it runs the whole matrix on its own server)`);
  }
  const label = parsed.label || `local-${new Date().toISOString().slice(0, 10)}`;
  const opts: LatencyBenchOptions = {
    ...defaultLatencyOptions,
    ...parsed,
    label,
    protocols: ["json", "custom"],
    modes: ["sequential", "burst"],
    receivers: [1, 3],
    verbose: false,
  };
  const iterations = Number(flags.get("iterations")?.at(-1) ?? 10_000);
  const outDir = path.join(RESULTS_DIR, fileSafe(label));

  quietConnectionLogs();
  const list = configurations(opts);
  console.log(
    `bench-all "${label}": ${list.length} configurations x ${opts.runs} runs x ${opts.count} messages, ` +
      `a fresh in-process server for every configuration`,
  );

  const latency = newResult({ ...opts, url: "ws://127.0.0.1:<fresh port per configuration>" });
  for (const [i, c] of list.entries()) {
    process.stdout.write(`  [${i + 1}/${list.length}] ${c.protocol} ${c.mode} ${c.size} chars -> ${c.receivers} receiver(s) ... `);
    const server = await freshServer();
    forgetSeenMessages();
    try {
      const config = await runConfig({ ...opts, url: `ws://127.0.0.1:${server.port}` }, c.protocol, c.receivers, c.size, c.mode);
      latency.configs.push(config);
      const s = configStats(config);
      console.log(`${s.latency_avg_ms!.mean.toFixed(3)} ms avg, ${s.throughput_msg_s!.mean.toFixed(0)} msg/s`);
    } finally {
      await server.stop();
    }
  }
  printTable(latency);

  console.log(`\nCodec benchmark (${iterations} iterations per timed run) ...`);
  const codec = runCodecBench({ iterations, label });
  printCodecTable(codec);

  const files = [
    ...writeResults(latency, outDir, "latency"),
    ...writeCodecResults(codec, outDir, "codec"),
  ];
  const summary = markdownSummary(latency, codec);
  const summaryPath = path.join(outDir, "summary.md");
  fs.writeFileSync(summaryPath, summary);
  files.push(summaryPath);

  console.log("\n" + summary);
  console.log(`Results written to:\n  ${files.join("\n  ")}`);
}

main().catch((error) => {
  console.error(`bench-all failed: ${(error as Error).message}`);
  process.exit(1);
});
