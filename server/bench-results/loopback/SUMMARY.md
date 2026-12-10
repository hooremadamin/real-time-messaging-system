# Protocol comparison: loopback run

JSON over WebSocket text frames vs the custom big-endian binary protocol over WebSocket binary frames.
Raw data: `latency.json`, `latency.csv`, `codec.json`, `codec.csv` in this folder.
Charts: `chart-frame-size.svg`, `chart-latency-throughput-64.svg`.

## Setup

| item | value |
|---|---|
| Date | 2026-12-10 (run started 16:29 UTC) |
| Machine | ASUS desktop board ("System Product Name"), AMD Ryzen 7 7700X 8-core / 16-thread, max 4.5 GHz |
| RAM | 31.2 GB |
| OS | Windows 11 Pro 10.0.26300 (build 26300) |
| Runtime | Node v26.13.1, tsx 4.23.15, ws 8.23.1, Express 5.3.0 |
| Network | Loopback only (`ws://127.0.0.1`), server and all clients in ONE Node process on ONE machine. No real network: no Wi-Fi, no bandwidth limit, no propagation delay |
| Server | The real server code (`startServer` + `createProtocolHandler`), in-memory store (`MemoryStore.seedDev(4)`), dev login. A fresh server for every configuration |
| Command | `cd server && npx tsx scripts/bench-all.ts --runs 10 --label loopback` (defaults: `--count 200 --warmup 20 --sizes 16,64,512,4096 --iterations 10000`) |
| Matrix | 2 protocols x 4 text sizes x 2 modes x 2 receiver setups = 32 configurations; 10 runs x 200 messages each, after 20 warm-up messages. Whole matrix took about 1 minute, so `--count` was not reduced |
| Text | ASCII (end-to-end); the codec bench adds Arabic text |

Definitions:
- **sequential**: the next message is sent only after the previous one reached every receiver and was acked -> latency.
- **burst**: all 200 messages are sent at once -> throughput.
- **1 receiver**: direct chat user 1 -> user 2. **3 receivers**: group chat, user 1 -> users 2, 3, 4.
- **Latency**: from just before the sender writes the frame until EVERY receiver has decoded it (the slowest receiver counts). One process, one clock, so no clock skew.
- Values are mean ± standard deviation across the 10 runs.
- Sizes are WebSocket payload bytes (no WebSocket frame header, no TCP/IP headers). Byte columns are means; JSON sizes vary by a byte or so because numbers (seq, ts) are written as decimal text.

## End-to-end latency, throughput and frame sizes

| receivers | mode | text chars | protocol | avg latency (ms) | p95 latency (ms) | throughput (msg/s) | chat frame sent (B) | chat frame received (B) | ack (B) | receipt sent / forwarded (B) |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | sequential | 16 | json | 0.075 ± 0.016 | 0.099 ± 0.032 | 11,009 ± 1,704 | 129 | 148 | 140 | 118 / 125 |
| 1 | sequential | 16 | custom | 0.083 ± 0.010 | 0.104 ± 0.020 | 9,846 ± 950 | 49 | 57 | 47 | 35 / 39 |
| 1 | sequential | 64 | json | 0.065 ± 0.004 | 0.081 ± 0.008 | 12,418 ± 749 | 177 | 196 | 140 | 118 / 125 |
| 1 | sequential | 64 | custom | 0.072 ± 0.003 | 0.090 ± 0.011 | 11,109 ± 373 | 97 | 105 | 47 | 35 / 39 |
| 1 | sequential | 512 | json | 0.062 ± 0.002 | 0.073 ± 0.006 | 13,050 ± 432 | 625 | 644 | 140 | 118 / 125 |
| 1 | sequential | 512 | custom | 0.071 ± 0.002 | 0.085 ± 0.010 | 11,169 ± 247 | 545 | 553 | 47 | 35 / 39 |
| 1 | sequential | 4096 | json | 0.082 ± 0.004 | 0.105 ± 0.011 | 10,110 ± 451 | 4209 | 4228 | 140 | 118 / 125 |
| 1 | sequential | 4096 | custom | 0.095 ± 0.003 | 0.139 ± 0.013 | 8,165 ± 190 | 4129 | 4137 | 47 | 35 / 39 |
| 1 | burst | 16 | json | 6.285 ± 0.338 | 6.360 ± 0.355 | 22,317 ± 1,084 | 129 | 148 | 140 | 118 / 125 |
| 1 | burst | 16 | custom | 7.416 ± 0.341 | 7.527 ± 0.348 | 18,482 ± 666 | 49 | 57 | 47 | 35 / 39 |
| 1 | burst | 64 | json | 6.670 ± 0.369 | 6.799 ± 0.409 | 21,262 ± 1,013 | 177 | 196 | 140 | 118 / 125 |
| 1 | burst | 64 | custom | 7.385 ± 0.224 | 7.475 ± 0.242 | 18,692 ± 443 | 97 | 105 | 47 | 35 / 39 |
| 1 | burst | 512 | json | 6.526 ± 0.226 | 6.643 ± 0.200 | 21,367 ± 631 | 625 | 644 | 140 | 118 / 125 |
| 1 | burst | 512 | custom | 8.817 ± 0.434 | 8.970 ± 0.580 | 15,733 ± 816 | 545 | 553 | 47 | 35 / 39 |
| 1 | burst | 4096 | json | 8.623 ± 1.109 | 10.895 ± 1.162 | 15,596 ± 1,535 | 4209 | 4228 | 140 | 118 / 125 |
| 1 | burst | 4096 | custom | 11.637 ± 1.541 | 13.628 ± 1.749 | 11,507 ± 986 | 4129 | 4137 | 47 | 35 / 39 |
| 3 | sequential | 16 | json | 0.187 ± 0.006 | 0.234 ± 0.037 | 4,994 ± 150 | 129 | 148 | 140 | 118 / 125 |
| 3 | sequential | 16 | custom | 0.206 ± 0.005 | 0.250 ± 0.035 | 4,505 ± 107 | 49 | 57 | 47 | 35 / 39 |
| 3 | sequential | 64 | json | 0.190 ± 0.008 | 0.242 ± 0.036 | 4,913 ± 197 | 177 | 196 | 140 | 118 / 125 |
| 3 | sequential | 64 | custom | 0.204 ± 0.004 | 0.250 ± 0.036 | 4,535 ± 92 | 97 | 105 | 47 | 35 / 39 |
| 3 | sequential | 512 | json | 0.196 ± 0.008 | 0.256 ± 0.028 | 4,754 ± 178 | 625 | 644 | 140 | 118 / 125 |
| 3 | sequential | 512 | custom | 0.213 ± 0.003 | 0.274 ± 0.016 | 4,330 ± 67 | 545 | 553 | 47 | 35 / 39 |
| 3 | sequential | 4096 | json | 0.230 ± 0.009 | 0.305 ± 0.037 | 4,072 ± 150 | 4209 | 4228 | 140 | 118 / 125 |
| 3 | sequential | 4096 | custom | 0.244 ± 0.011 | 0.330 ± 0.047 | 3,686 ± 145 | 4129 | 4137 | 47 | 35 / 39 |
| 3 | burst | 16 | json | 16.536 ± 1.617 | 16.616 ± 1.630 | 10,507 ± 821 | 129 | 148 | 140 | 118 / 125 |
| 3 | burst | 16 | custom | 18.666 ± 1.134 | 18.747 ± 1.144 | 9,167 ± 532 | 49 | 57 | 47 | 35 / 39 |
| 3 | burst | 64 | json | 16.503 ± 0.977 | 16.614 ± 1.026 | 10,419 ± 548 | 177 | 196 | 140 | 118 / 125 |
| 3 | burst | 64 | custom | 18.805 ± 1.100 | 18.898 ± 1.134 | 9,081 ± 522 | 97 | 105 | 47 | 35 / 39 |
| 3 | burst | 512 | json | 17.687 ± 1.758 | 17.992 ± 1.986 | 9,694 ± 934 | 625 | 644 | 140 | 118 / 125 |
| 3 | burst | 512 | custom | 19.834 ± 1.827 | 19.974 ± 1.977 | 8,599 ± 694 | 545 | 553 | 47 | 35 / 39 |
| 3 | burst | 4096 | json | 19.431 ± 1.309 | 24.039 ± 2.739 | 7,762 ± 708 | 4209 | 4228 | 140 | 118 / 125 |
| 3 | burst | 4096 | custom | 22.439 ± 2.066 | 26.159 ± 2.319 | 6,757 ± 537 | 4129 | 4137 | 47 | 35 / 39 |

### Custom relative to JSON

Positive latency = custom is slower; negative throughput = custom delivers fewer messages per second.

| receivers | text chars | sequential avg latency: custom vs JSON | burst throughput: custom vs JSON |
|---|---|---|---|
| 1 | 16 | +10.0 % (7.5 µs) | -17.2 % |
| 1 | 64 | +10.6 % (6.9 µs) | -12.1 % |
| 1 | 512 | +14.7 % (9.1 µs) | -26.4 % |
| 1 | 4096 | +15.2 % (12.5 µs) | -26.2 % |
| 3 | 16 | +10.3 % (19.3 µs) | -12.8 % |
| 3 | 64 | +7.5 % (14.3 µs) | -12.8 % |
| 3 | 512 | +8.4 % (16.5 µs) | -11.3 % |
| 3 | 4096 | +6.2 % (14.3 µs) | -12.9 % |

### Bytes on the wire per chat message, everything included (1 receiver, from the table)

chat sent + chat received + ack + delivered receipt + forwarded receipt:

| text chars | JSON (B) | custom (B) | custom saves |
|---|---|---|---|
| 16 | 129 + 148 + 140 + 118 + 125 = 660 | 49 + 57 + 47 + 35 + 39 = 227 | 433 B (65.6 %) |
| 64 | 177 + 196 + 140 + 118 + 125 = 756 | 97 + 105 + 47 + 35 + 39 = 323 | 433 B (57.3 %) |
| 512 | 625 + 644 + 140 + 118 + 125 = 1652 | 545 + 553 + 47 + 35 + 39 = 1219 | 433 B (26.2 %) |
| 4096 | 4209 + 4228 + 140 + 118 + 125 = 8820 | 4129 + 4137 + 47 + 35 + 39 = 8387 | 433 B (4.9 %) |

## Codec only (no network): encoded size per message type

| message | JSON (B) | custom (B) | custom saves (B) | custom saves (%) |
|---|---|---|---|---|
| hello (200-char JWT) | 309 | 233 | 76 | 24.6 % |
| hello_ok | 166 | 48 | 118 | 71.1 % |
| chat 16 chars (client -> server) | 129 | 49 | 80 | 62.0 % |
| chat 64 chars (client -> server) | 177 | 97 | 80 | 45.2 % |
| chat 512 chars (client -> server) | 625 | 545 | 80 | 12.8 % |
| chat 4096 chars (client -> server) | 4209 | 4129 | 80 | 1.9 % |
| chat 16 chars Arabic (client -> server) | 140 | 60 | 80 | 57.1 % |
| chat 64 chars Arabic (client -> server) | 228 | 148 | 80 | 35.1 % |
| chat 512 chars Arabic (client -> server) | 1054 | 974 | 80 | 7.6 % |
| chat 4096 chars Arabic (client -> server) | 7662 | 7582 | 80 | 1.0 % |
| chat 16 chars (server -> receiver) | 151 | 57 | 94 | 62.3 % |
| chat 64 chars (server -> receiver) | 199 | 105 | 94 | 47.2 % |
| chat 512 chars (server -> receiver) | 647 | 553 | 94 | 14.5 % |
| chat 4096 chars (server -> receiver) | 4231 | 4137 | 94 | 2.2 % |
| ack | 143 | 47 | 96 | 67.1 % |
| delivered (client -> server) | 121 | 35 | 86 | 71.1 % |
| delivered (server -> sender, with by) | 128 | 39 | 89 | 69.5 % |
| sync_done | 102 | 31 | 71 | 69.6 % |
| error (with refId) | 202 | 84 | 118 | 58.4 % |
| ping | 84 | 27 | 57 | 67.9 % |
| pong | 132 | 43 | 89 | 67.4 % |

## Codec only: encode / decode speed

Operations per second, median of 5 timed runs of 10,000 iterations after a warm-up run. "enc+dec/s" = one encode plus one decode.

| message | JSON encode/s | JSON decode/s | JSON enc+dec/s | custom encode/s | custom decode/s | custom enc+dec/s | JSON / custom (enc+dec) |
|---|---|---|---|---|---|---|---|
| hello (200-char JWT) | 4,447,607 | 809,494 | 684,847 | 451,622 | 443,147 | 223,672 | 3.06x |
| hello_ok | 4,232,625 | 907,169 | 747,055 | 650,309 | 357,322 | 230,610 | 3.24x |
| chat 16 chars (client -> server) | 4,862,394 | 1,001,863 | 830,703 | 739,284 | 506,742 | 300,657 | 2.76x |
| chat 64 chars (client -> server) | 4,495,999 | 953,334 | 786,553 | 476,581 | 491,224 | 241,896 | 3.25x |
| chat 512 chars (client -> server) | 2,905,288 | 634,385 | 520,690 | 323,130 | 418,578 | 182,356 | 2.86x |
| chat 4096 chars (client -> server) | 657,237 | 168,911 | 134,376 | 79,230 | 185,034 | 55,476 | 2.42x |
| chat 16 chars Arabic (client -> server) | 3,268,615 | 957,607 | 740,626 | 783,656 | 480,448 | 297,844 | 2.49x |
| chat 64 chars Arabic (client -> server) | 2,995,716 | 893,807 | 688,411 | 513,342 | 462,413 | 243,274 | 2.83x |
| chat 512 chars Arabic (client -> server) | 1,741,159 | 545,197 | 415,191 | 233,891 | 361,878 | 142,069 | 2.92x |
| chat 4096 chars Arabic (client -> server) | 372,453 | 131,403 | 97,134 | 71,145 | 124,670 | 45,296 | 2.14x |
| chat 16 chars (server -> receiver) | 4,248,810 | 961,150 | 783,834 | 809,094 | 495,924 | 307,466 | 2.55x |
| chat 64 chars (server -> receiver) | 3,990,582 | 895,616 | 731,454 | 573,865 | 480,377 | 261,488 | 2.80x |
| chat 512 chars (server -> receiver) | 2,837,604 | 613,140 | 504,195 | 331,290 | 400,474 | 181,306 | 2.78x |
| chat 4096 chars (server -> receiver) | 714,485 | 169,261 | 136,843 | 87,352 | 184,227 | 59,256 | 2.31x |
| ack | 4,612,546 | 952,209 | 789,272 | 673,700 | 358,838 | 234,131 | 3.37x |
| delivered (client -> server) | 4,938,515 | 1,022,903 | 847,386 | 1,058,436 | 529,779 | 353,061 | 2.40x |
| delivered (server -> sender, with by) | 4,612,759 | 995,639 | 818,887 | 1,023,919 | 512,505 | 341,549 | 2.40x |
| sync_done | 5,355,039 | 1,080,100 | 898,812 | 1,100,909 | 532,646 | 358,968 | 2.50x |
| error (with refId) | 3,988,513 | 833,966 | 689,746 | 303,337 | 335,554 | 159,317 | 4.33x |
| ping | 6,428,388 | 1,106,011 | 943,654 | 1,054,474 | 543,951 | 358,842 | 2.63x |
| pong | 5,054,079 | 943,877 | 795,342 | 645,586 | 356,047 | 229,484 | 3.47x |

## Analysis (from the numbers above only)

- **Custom always wins on size, by a fixed amount.** A client chat frame is exactly 80 B smaller in custom at every text length (129 vs 49 B at 16 chars, 4209 vs 4129 B at 4096 chars); the server-to-receiver copy is 94 B smaller. The saving is the header: JSON repeats field names (`"v"`, `"type"`, `"id"`, `"ts"`, `"conversationId"`, `"text"`) and writes numbers as decimal text, while custom uses fixed-width binary fields. Counting the chat, the ack and both receipts, custom saves 433 B per delivered message (57.3 % at 64 chars).
- **The size gap shrinks as the text grows.** Because the saving is a constant 80 B and the text is copied byte-for-byte in both, the relative saving falls from 62.0 % (16 chars) to 45.2 % (64), 12.8 % (512) and 1.9 % (4096). For long messages the two protocols are almost the same size.
- **Binary UUIDs and integers matter most for small control frames.** A UUID is 16 raw bytes in custom but a 36-character quoted string plus field name in JSON: adding `pingId` grows ping into pong by 48 B in JSON (84 -> 132 B) but only 16 B in custom (27 -> 43 B). Control frames are where custom saves the most: ack 143 vs 47 B (67.1 %), delivered 121 vs 35 B (71.1 %), sync_done 102 vs 31 B (69.6 %), ping 84 vs 27 B (67.9 %).
- **Arabic text costs the same extra bytes in both protocols.** Arabic letters are 2 bytes in UTF-8 and both protocols carry UTF-8 text, so 64 Arabic characters add 51 B to both (JSON 177 -> 228 B, custom 97 -> 148 B) and 4096 add 3453 B to both (JSON 4209 -> 7662 B, custom 4129 -> 7582 B). The absolute saving stays 80 B, but the relative saving drops further: 35.1 % at 64 Arabic characters and 1.0 % at 4096.
- **On loopback, JSON is faster end-to-end.** Custom's sequential latency is 6.2 % to 15.2 % higher (64 chars, 1 receiver: 0.072 ± 0.003 ms vs 0.065 ± 0.004 ms) and its burst throughput 11.3 % to 26.4 % lower (64 chars, 1 receiver: 18,692 vs 21,262 msg/s). At 16 chars / 1 receiver the latency difference (0.083 ± 0.010 vs 0.075 ± 0.016 ms) is within one standard deviation; in all other configurations JSON is ahead by more than the run-to-run spread.
- **The reason is CPU time in the codec, not bytes.** JSON encodes chat 64 at 4,495,999 ops/s against 476,581 for custom (9.4x), and decodes at 953,334 vs 491,224 ops/s (1.9x); one encode+decode costs about 1.27 µs in JSON vs 4.13 µs in custom. A direct message is encoded and decoded twice (sender -> server, server -> receiver), about 5.7 µs extra, close to the measured 6.9 µs latency gap at 64 chars. On loopback the 80 B saved cost almost nothing to send, so the slower encoder decides. Only for decoding large texts is custom ahead (4096 chars: 185,034 vs 168,911 decodes/s).
- **Group fan-out multiplies cost the same way for both.** Going from 1 to 3 receivers raises sequential latency 2.9x for JSON (0.065 -> 0.190 ms) and 2.8x for custom (0.072 -> 0.204 ms), and halves burst throughput for both (JSON 21,262 -> 10,419, custom 18,692 -> 9,081 msg/s at 64 chars). Each extra receiver also gets its own copy of the frame, so at 64 chars a group message puts 3 x 196 = 588 B (JSON) vs 3 x 105 = 315 B (custom) on the receivers' links. The relative latency penalty of custom is smaller with 3 receivers (6.2 % to 10.3 %) than with 1 (10.0 % to 15.2 %).
- **Limit of this run.** Loopback hides what the byte savings buy on a real link (bandwidth, Wi-Fi airtime). These numbers show the protocols' CPU cost and exact sizes; the Wi-Fi run between two machines (`npm run bench -- --url ws://<laptop-ip>:3000`) is needed to see whether the 57 % smaller per-message traffic outweighs the slower encoder there.
