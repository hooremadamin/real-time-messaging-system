# Protocol Performance: JSON vs Custom Binary (Person 2)

This page compares the two application-layer protocols described in [protocols.md](protocols.md) on **latency**, **message size** and **throughput**. The loopback run is complete. The Wi-Fi run is still to do; its instructions and an empty results table are [at the end](#how-to-repeat-on-wi-fi).

All numbers come from `server/bench-results/loopback/`. The full tables are in [SUMMARY.md](../server/bench-results/loopback/SUMMARY.md), and the raw samples are in `latency.json` / `latency.csv` and `codec.json` / `codec.csv` in the same folder.

**Headline:** custom binary is always smaller on the wire, by a fixed 80 B per client chat frame. That is 57 % of all bytes per delivered 64-character message. On loopback, though, JSON is faster: custom's latency is 6–15 % higher and its throughput 11–26 % lower, because encoding and decoding cost more CPU.

## Methodology

### What is measured

| Metric | Exact meaning here | How it is measured |
|---|---|---|
| **Latency** | One-way, end-to-end: from just before the sender writes the chat frame until **every** receiver has decoded it (the slowest receiver counts). It includes the server's decode, store, ack and re-encode. | `performance.now()` around each message. Sender and receivers run in **one Node process**, so they share one clock and there is no clock skew. Per run: avg, p50, p95, min and max over the 200 messages. |
| **Throughput** | Messages per second: messages in the run ÷ time from the first send until the last message reached every receiver. | **Burst** mode: all 200 messages are written at once, so the server and clients run flat out. |
| **Size** | WebSocket **payload** bytes of each frame: the UTF-8 bytes of the JSON text, or the length of the binary frame. The WebSocket frame header (2–14 B) and TCP/IP headers are not counted. | `frameSize()` in `protocol/src/codec.ts`, measured on the real frames during the run and in the codec benchmark. |
| **Codec speed** | Encode / decode operations per second, with no network. | `codec-bench.ts`: the median of 5 timed runs of 10 000 iterations, after a warm-up run. |

**Modes**
- **Sequential:** the next message is sent only after the previous one reached every receiver and was acked. This measures latency with no queueing.
- **Burst:** all messages are sent at once. This measures throughput. Burst "latency" includes waiting in queues, so it is not comparable to sequential latency.

**Receivers**
- **1 receiver:** a direct chat from user 1 to user 2.
- **3 receivers:** a group chat from user 1 to users 2, 3 and 4.

Nothing on the server is switched off: every message is stored, acked, and its delivered receipt is recorded and forwarded, exactly as for the phones.

### Setup

| Item | Value |
|---|---|
| Machine | AMD Ryzen 7 7700X (8 cores / 16 threads), 31.2 GB RAM, ASUS desktop board. A desktop, not the team laptop. |
| OS / runtime | Windows 11 Pro (build 26300), Node v26.13.1, tsx 4.23.15, ws 8.23.1, Express 5.3.0 |
| Network | **Loopback only** (`ws://127.0.0.1`). The server and all clients run in one process on one machine, with no Wi-Fi, no bandwidth limit and no propagation delay. |
| Server | The real server code (`startServer` + `createProtocolHandler`) with the in-memory store and dev login. A **fresh server for every configuration**, so messages stored earlier cannot affect later ones. |
| Protocols | JSON (text frames) and custom binary (binary frames) |
| Message size | 16, 64, 512 and 4 096 characters of ASCII text. The codec benchmark also uses Arabic text. |
| Number of clients | 2 (1 sender + 1 receiver) or 4 (1 sender + 3 receivers) |
| Samples | **10 runs** per configuration × 200 messages per run, after 20 unmeasured warm-up messages |
| Matrix | 2 protocols × 4 sizes × 2 modes × 2 receiver setups = 32 configurations, about 1 minute in total |
| Command | `cd server && npx tsx scripts/bench-all.ts --runs 10 --label loopback` (same as `npm run bench:all -- --runs 10 --label loopback`) |

Values below are **mean ± standard deviation across the 10 runs**.

## Results

### Message size

![Chat frame size vs text length](../server/bench-results/loopback/chart-frame-size.svg)

Encoded size per message type (codec benchmark):

| Message | JSON (B) | Custom (B) | Custom saves |
|---|---|---|---|
| hello (200-char JWT) | 309 | 233 | 76 B (24.6 %) |
| hello_ok | 166 | 48 | 118 B (71.1 %) |
| chat 16 chars, client → server | 129 | 49 | 80 B (62.0 %) |
| chat 64 chars, client → server | 177 | 97 | 80 B (45.2 %) |
| chat 512 chars, client → server | 625 | 545 | 80 B (12.8 %) |
| chat 4096 chars, client → server | 4209 | 4129 | 80 B (1.9 %) |
| chat 64 chars **Arabic**, client → server | 228 | 148 | 80 B (35.1 %) |
| chat 64 chars, server → receiver | 199 | 105 | 94 B (47.2 %) |
| ack | 143 | 47 | 96 B (67.1 %) |
| delivered (client → server) | 121 | 35 | 86 B (71.1 %) |
| delivered (server → sender, with `by`) | 128 | 39 | 89 B (69.5 %) |
| sync_done | 102 | 31 | 71 B (69.6 %) |
| error (with refId) | 202 | 84 | 118 B (58.4 %) |
| ping | 84 | 27 | 57 B (67.9 %) |
| pong | 132 | 43 | 89 B (67.4 %) |

**All bytes for one delivered message** (1 receiver: chat sent + chat received + ack + delivered receipt + forwarded receipt):

| Text chars | JSON (B) | Custom (B) | Custom saves |
|---|---|---|---|
| 16 | 660 | 227 | 433 B (65.6 %) |
| 64 | 756 | 323 | 433 B (57.3 %) |
| 512 | 1652 | 1219 | 433 B (26.2 %) |
| 4096 | 8820 | 8387 | 433 B (4.9 %) |

### Latency and throughput

![Latency and throughput at 64 characters](../server/bench-results/loopback/chart-latency-throughput-64.svg)

| Receivers | Text chars | Protocol | Sequential avg latency (ms) | Sequential p95 (ms) | Burst throughput (msg/s) |
|---|---|---|---|---|---|
| 1 | 16 | JSON | 0.075 ± 0.016 | 0.099 ± 0.032 | 22,317 ± 1,084 |
| 1 | 16 | custom | 0.083 ± 0.010 | 0.104 ± 0.020 | 18,482 ± 666 |
| 1 | 64 | JSON | 0.065 ± 0.004 | 0.081 ± 0.008 | 21,262 ± 1,013 |
| 1 | 64 | custom | 0.072 ± 0.003 | 0.090 ± 0.011 | 18,692 ± 443 |
| 1 | 512 | JSON | 0.062 ± 0.002 | 0.073 ± 0.006 | 21,367 ± 631 |
| 1 | 512 | custom | 0.071 ± 0.002 | 0.085 ± 0.010 | 15,733 ± 816 |
| 1 | 4096 | JSON | 0.082 ± 0.004 | 0.105 ± 0.011 | 15,596 ± 1,535 |
| 1 | 4096 | custom | 0.095 ± 0.003 | 0.139 ± 0.013 | 11,507 ± 986 |
| 3 | 16 | JSON | 0.187 ± 0.006 | 0.234 ± 0.037 | 10,507 ± 821 |
| 3 | 16 | custom | 0.206 ± 0.005 | 0.250 ± 0.035 | 9,167 ± 532 |
| 3 | 64 | JSON | 0.190 ± 0.008 | 0.242 ± 0.036 | 10,419 ± 548 |
| 3 | 64 | custom | 0.204 ± 0.004 | 0.250 ± 0.036 | 9,081 ± 522 |
| 3 | 512 | JSON | 0.196 ± 0.008 | 0.256 ± 0.028 | 9,694 ± 934 |
| 3 | 512 | custom | 0.213 ± 0.003 | 0.274 ± 0.016 | 8,599 ± 694 |
| 3 | 4096 | JSON | 0.230 ± 0.009 | 0.305 ± 0.037 | 7,762 ± 708 |
| 3 | 4096 | custom | 0.244 ± 0.011 | 0.330 ± 0.047 | 6,757 ± 537 |

Custom relative to JSON (positive latency = custom slower; negative throughput = custom delivers fewer msg/s):

| Receivers | Text chars | Sequential latency | Burst throughput |
|---|---|---|---|
| 1 | 16 | +10.0 % (+7.5 µs) | −17.2 % |
| 1 | 64 | +10.6 % (+6.9 µs) | −12.1 % |
| 1 | 512 | +14.7 % (+9.1 µs) | −26.4 % |
| 1 | 4096 | +15.2 % (+12.5 µs) | −26.2 % |
| 3 | 16 | +10.3 % (+19.3 µs) | −12.8 % |
| 3 | 64 | +7.5 % (+14.3 µs) | −12.8 % |
| 3 | 512 | +8.4 % (+16.5 µs) | −11.3 % |
| 3 | 4096 | +6.2 % (+14.3 µs) | −12.9 % |

### Codec CPU cost (no network)

| Message | JSON encode/s | Custom encode/s | JSON decode/s | Custom decode/s | JSON / custom (encode + decode) |
|---|---|---|---|---|---|
| chat 64 chars | 4,495,999 | 476,581 | 953,334 | 491,224 | 3.25x |
| chat 4096 chars | 657,237 | 79,230 | 168,911 | 185,034 | 2.42x |
| ack | 4,612,546 | 673,700 | 952,209 | 358,838 | 3.37x |
| ping | 6,428,388 | 1,054,474 | 1,106,011 | 543,951 | 2.63x |

Across all 21 message types, JSON's encode + decode is 2.1x to 4.3x faster. The complete table is in [SUMMARY.md](../server/bench-results/loopback/SUMMARY.md).

## Analysis

- **Custom always wins on size, by a fixed amount.** A client chat frame is exactly 80 B smaller and the server's copy to the receiver 94 B smaller, whatever the text length. The saving is all in the header. JSON repeats field names, writes the UUID as 36 characters and writes numbers as decimal text. Custom uses a fixed 27-byte header with a 16-byte UUID and binary integers.
- **The relative saving shrinks as the text grows.** The text is copied byte for byte in both protocols, so the chat frame saving falls from 62 % (16 chars) to 45 % (64), 13 % (512) and 1.9 % (4 096). Arabic text adds the same UTF-8 bytes to both, which lowers the percentage again (35 % at 64 Arabic characters).
- **Control frames are where custom saves most.** ack, delivered, sync_done, ping and pong are 67–71 % smaller. Each delivered message needs an ack and two receipts, so counting everything custom saves 433 B per message, 57 % at 64 characters.
- **On loopback, JSON is faster.** Custom's sequential latency is 6–15 % higher and its burst throughput 11–26 % lower. The one difference within a standard deviation is at 16 characters with 1 receiver.
- **The cause is CPU time in the codec, not bytes.** At 64 characters JSON encodes 9.4x faster, because `JSON.stringify` is native code while the binary encoder is JavaScript writing through a `DataView`. A direct message is encoded and decoded twice (sender → server → receiver), which predicts about 5.7 µs of extra time for custom. The measured gap is 6.9 µs. On loopback, sending 80 extra bytes costs almost nothing, so the slower encoder decides.
- **Group fan-out costs both protocols the same.** Going from 1 to 3 receivers raises sequential latency about 2.9x and halves burst throughput for both. Every extra receiver gets its own copy of the frame, so custom's size advantage grows with the group: 3 × 105 = 315 B against 3 × 196 = 588 B at 64 characters.
- **Expected on Wi-Fi:** every byte costs airtime there, and a round trip takes milliseconds rather than microseconds. The 7–19 µs CPU gap will then be small next to the network time, while the 57 % fewer bytes may help, especially with many phones sharing one access point. This is a prediction that the Wi-Fi run below has to confirm.

## Limitations

- **Loopback only.** There is no real network, so these numbers show the protocols' CPU cost and exact sizes, but not what the smaller frames gain in bandwidth or Wi-Fi airtime.
- **One machine, one process.** Clients and server share the same CPU and event loop, so client-side encoding and decoding count in the latency, as they would on a phone. The machine is a desktop, not the team laptop that will run the server in the demo.
- **In-memory store.** With Person 4's PostgreSQL every message waits for a database write. That adds the same time to both protocols and will dominate latency.
- **Sizes leave out the WebSocket and TCP/IP headers.** The WebSocket header is 2 B for a payload up to 125 B and 4 B above that, plus a 4-byte mask from the client. It is therefore slightly larger for JSON chats (over 125 B), and the real gap is a little bigger than shown.
- **JIT warm-up:** 20 warm-up messages per configuration and a warm-up run in the codec benchmark. The standard deviations show the remaining run-to-run noise.

## How to repeat on Wi-Fi

The server runs on the **team laptop**. The benchmark runs on a **second laptop** on the same Wi-Fi, because it is a Node script and cannot run on a phone. All its clients run in one process on the second laptop, so every message crosses the Wi-Fi twice (sender → laptop → receiver), timed on one clock.

**1. On the server laptop**

```
cd server
npm install
npx tsx src/server.ts
```

The server prints `http://<LAN-IP>:3000`; note that IP. Allow Node through the Windows firewall on private networks (port 3000). Open `http://<LAN-IP>:3000/dashboard` to see how many clients are connected.

**2. On the second laptop** (a clone of the repo; `cd server && npm install` once)

Near the access point (about 1–2 m, same room):

```
npm run bench -- --url ws://<laptop-LAN-IP>:3000 --runs 10 --receivers 1,3 --label wifi-near
```

Far from the access point (another room, through walls; or as far as the signal still works):

```
npm run bench -- --url ws://<laptop-LAN-IP>:3000 --runs 10 --receivers 1,3 --label wifi-far
```

Optional: add `--arabic` for Arabic text. The default sizes are 16, 64, 512 and 4 096 characters, both protocols and both modes, 200 messages per run. If a run times out on weak Wi-Fi, add `--count 100` or `--timeout 60000` and note it.

**Restart the server between labels** (Ctrl+C, then start it again). The in-memory store keeps every benchmark message, and a fresh server keeps the runs comparable, as in the loopback run.

The results are written on the second laptop to `server/bench-results/latency-wifi-near.json` / `.csv` and `latency-wifi-far.json` / `.csv`. Use the `latency_avg_ms_mean`, `latency_p95_ms_mean` and `throughput_msg_s_mean` columns, with their `_std` columns, for the table below.

**3. Phones as extra clients (optional, for the "number of clients" column).** Open the app on N phones, log them in as other dev users and keep them connected during the run. Read the number of connected clients from the dashboard. The app's `rtt` event (`ChatClient`) also shows each phone's ping round-trip time, which you can note as a side measurement.

**What to record for each label**
- Date and time; models of both laptops; which laptop runs the server
- Access point: phone hotspot or router, band (2.4 / 5 GHz)
- **Distance from each laptop to the access point** (metres) and walls in between
- Signal strength if visible (Windows: `netsh wlan show interfaces` → Signal)
- **Number of clients** connected during the run (from the dashboard), and anything else using the Wi-Fi
- The exact command line, including any changed `--count` / `--timeout`

**Results template (64-character messages; copy rows for other sizes)**

| Label | Distance to AP (m) | Clients connected | Receivers | Protocol | Seq. avg latency (ms) | Seq. p95 (ms) | Burst throughput (msg/s) | Chat frame sent / received (B) |
|---|---|---|---|---|---|---|---|---|
| loopback | – | 2 | 1 | JSON | 0.065 ± 0.004 | 0.081 ± 0.008 | 21,262 ± 1,013 | 177 / 196 |
| loopback | – | 2 | 1 | custom | 0.072 ± 0.003 | 0.090 ± 0.011 | 18,692 ± 443 | 97 / 105 |
| wifi-near | | | 1 | JSON | | | | |
| wifi-near | | | 1 | custom | | | | |
| wifi-near | | | 3 | JSON | | | | |
| wifi-near | | | 3 | custom | | | | |
| wifi-far | | | 1 | JSON | | | | |
| wifi-far | | | 1 | custom | | | | |
| wifi-far | | | 3 | JSON | | | | |
| wifi-far | | | 3 | custom | | | | |

What to look for: whether the gap between JSON and custom reverses on Wi-Fi (smaller frames winning), whether it widens at "far", and whether the 4 096-character messages show a larger difference in throughput than the short ones.
