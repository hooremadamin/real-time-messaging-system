# Report draft: Person 2 sections (about 1 page)

<!-- Condensed for the 3-page team PDF. Full details: docs/protocols.md, docs/performance-results.md. -->

## Application-layer protocols

Both protocols carry the same messages: a **header** (version, type, message UUID, timestamp) and a type-specific **body**. There are 9 types: hello, hello_ok, chat, ack, error, delivered, sync_done, ping and pong. Both share one validation step, so they accept exactly the same messages. The protocol is chosen **per connection** by the frame kind of the client's `hello` (text = JSON, binary = custom). The server re-encodes each message per recipient, so phones on different protocols can chat, and a frame in the wrong protocol gets a `WRONG_PROTOCOL` error.

- **Protocol 1, JSON:** one JSON object per WebSocket **text** frame, e.g. `{"v":1,"type":"chat","id":"<uuid>","ts":…,"conversationId":7,"text":"hi"}`. It is readable and built into every browser, but it repeats field names and sends UUIDs and numbers as text.
- **Protocol 2, custom binary:** one WebSocket **binary** frame per message, big-endian. A fixed **27-byte header** (version u8, type u8, flags u8, UUID 16 B, timestamp u64) is followed by a fixed-position body (u32 ids, `u16` length + UTF-8 text). No field names are sent. It is compact but unreadable without a decoder, and changes need a new version number.
- **Key differences:** text vs binary framing; a header of about 84 B vs 27 B; a UUID of 36 characters vs 16 bytes; easy to extend vs a fixed layout; easy to debug vs a hex dump.
- **Reliability (both protocols):** each chat has a client-made UUID. The server stores it, then sends an **ack** with a sequence number. The client **retries with the same id** until acked and reports "failed" after 5 tries, so no message is lost silently. **Duplicates** are dropped on the server by (sender, id) and on the client by seq and id. **Offline sync:** `hello` carries `since` (the highest seq the client has), and the server replays everything newer, then sends `sync_done`. **Delivered receipts** are cumulative, and an application-level **ping/pong keepalive** detects dead connections (e.g. airplane mode).

## Performance evaluation

**Setup:** the real server with an in-memory store, over loopback on one machine (Ryzen 7 7700X, Windows 11, Node 26). The sender and receivers run in one process, so all timing uses one clock. Text sizes were 16, 64, 512 and 4 096 characters, with 1 receiver (direct chat) or 3 receivers (group). Each configuration had **10 runs × 200 messages** after 20 warm-up messages, and the results are mean ± standard deviation. **Latency** runs from send until every receiver has decoded the message, in sequential mode. **Throughput** is messages per second in burst mode, with all 200 messages sent at once. **Size** counts WebSocket payload bytes.

| 64-char message, 1 receiver | JSON | Custom |
|---|---|---|
| Chat frame, client → server | 177 B | 97 B (−45 %) |
| All bytes per delivered message (chat ×2, ack, 2 receipts) | 756 B | 323 B (−57 %) |
| Avg latency, sequential | 0.065 ± 0.004 ms | 0.072 ± 0.003 ms (+11 %) |
| Throughput, burst | 21,262 ± 1,013 msg/s | 18,692 ± 443 msg/s (−12 %) |

*(Figures: `chart-frame-size.svg`, `chart-latency-throughput-64.svg`.)*

- **Size:** custom saves a fixed 80 B per chat frame and 67–71 % on control frames (ack, receipt, ping). The relative saving falls with text length, from 62 % at 16 characters to 1.9 % at 4 096.
- **Speed:** on loopback, JSON is faster in every configuration: custom's latency is 6–15 % higher and its throughput 11–26 % lower. The native `JSON.stringify` encodes 9.4x faster than our JavaScript binary encoder, and the extra codec time (about 5.7 µs predicted) matches the measured gap (6.9 µs).
- **Scaling:** 3 receivers raise latency about 2.9x and halve throughput for both protocols. Custom's byte saving grows with the group size.
- **Limitation:** loopback has no bandwidth or airtime cost, so it only shows CPU cost. On Wi-Fi the smaller frames are expected to matter more; a near/far Wi-Fi run is planned (`npm run bench -- --url ws://<laptop-IP>:3000 --runs 10`).
