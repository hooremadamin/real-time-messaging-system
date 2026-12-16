# Pulse — Design Document
**CSEN 503 · Real-time client-server messaging** · Team: Hoor Emad 64-15847 (P1, server) · Basel Alkasban 64-16788 (P2, protocols) · Rola Raef 64-6508 (P3, app) · Abdullah Amr 64-7111 (P4, database) · Repo: github.com/hooremadamin/real-time-messaging-system

**What it is:** phones on the same Wi-Fi open `http://<laptop-IP>:3000` and chat in real time (private and group chats) through one laptop server. Every message is acknowledged, survives airplane mode, and arrives exactly once, in either of two application-layer protocols.

**Stack:** TypeScript everywhere · Node.js + Express 5 + `ws` (server) · React 19 + Vite (phone app) · PostgreSQL 17 + Prisma 7 (storage) · JWT + bcrypt (login).

## 1. Design decisions per layer

**Application layer** (details in §2)

- Two protocols over the same WebSocket: **JSON** (text frames) and **custom binary** (binary frames); chosen per phone.
- One shared module (`protocol/src/`) is used by both the server and the app, so both sides encode and decode identically.
- HTTP (REST, `/api`) for register, login, chat lists and history; WebSocket for live messages, acks, receipts and sync.

**Transport layer**

- **TCP** through WebSocket (an HTTP Upgrade handshake, then one long-lived full-duplex connection). TCP gives ordering and retransmission *while the connection lives*.
- TCP does **not** survive a dropped connection (airplane mode, Wi-Fi switch), so reliability is also handled in the application layer: ids, acks, retries, sync (§2.3).
- **Heartbeat:** the server pings every 4 s and drops a client that missed the last ping, so a dead phone leaves within 8 s. The app also sends its own ping after 10 s of silence.
- The event-driven Node server never blocks on one client. Frames are capped at 1 MiB, and bad input gets an error, never a crash.

**Network layer**

- IPv4 on the local network. The server listens on `0.0.0.0:3000` and prints its LAN IP; phones need no setup, just the URL.
- No NAT or internet needed: everything stays inside the Wi-Fi network (router or phone hotspot).

**Link layer**

- Wi-Fi (802.11) between phones and laptop; the laptop may also be on Ethernet to the router. Measured near vs. far from the access point in §4.

## 2. Application-layer protocols

### 2.1 Message model (shared by both)

- Every message has a **header** (version, type, message UUID, timestamp) and a **body** for its type.
- 9 types: `hello` / `hello_ok` (login + protocol choice), `chat`, `ack`, `delivered`, `sync_done`, `ping` / `pong`, `error`.
- One validation step for both protocols, so they accept exactly the same messages. Bad frames get an `error` naming the message id.

### 2.2 The two protocols

| | Protocol 1: JSON | Protocol 2: custom binary |
|---|---|---|
| Frame | WebSocket **text** frame, one JSON object | WebSocket **binary** frame, big-endian |
| Header | field names + values as text (≈ 84 B) | fixed **27 B**: version u8, type u8, flags u8, UUID 16 B, time u64 |
| Body | `"conversationId":7,"text":"hi"` | fields in fixed order: u32 ids, u16 length + UTF-8 text |
| UUID | 36 characters | 16 raw bytes |
| Strengths | readable, native in browsers, easy to extend | compact (no field names) |
| Weaknesses | larger; repeats names in every message | needs a decoder; layout changes need a new version |

- **Choosing a protocol:** the frame kind of a phone's `hello` decides (text = JSON, binary = custom). A new `hello` switches it. The user picks it in Settings → *Message format*.
- **Interoperability:** the server decodes into the shared model and **re-encodes per recipient**, so a JSON phone and a binary phone chat normally. A frame in the wrong protocol gets `WRONG_PROTOCOL`.
- **Encapsulation:** special characters (quotes, braces, `|`, `\`, newlines, Arabic, emoji) are carried exactly: JSON escaping in Protocol 1, length-prefixed UTF-8 in Protocol 2. Tested.

### 2.3 Reliability: no loss, no duplicates

- **Message ids:** the sending phone makes a UUID per message and keeps it in an outbox (survives closing the app).
- **Ack after storage:** the server stores the message **first**, then sends `ack` with its sequence number (`seq`). No ack, no "Sent".
- **Retries:** no ack within 3 s → the phone reconnects and resends with the **same id**. After 5 tries: "Not sent" + Retry (never silently lost).
- **Duplicates:** the database has a unique key on (sender, message id). A resend is acked again but not stored or forwarded twice. The phone also ignores ids/seqs it already shows.
- **Offline sync:** `hello` carries `since` (the highest `seq` the phone has). The server replays everything newer in order, then `sync_done`.
- **Receipts:** the receiving phone sends `delivered` (cumulative up to a `seq`); the sender sees "Delivered" / "Delivered to 2 of 3".
- **Order:** the server handles messages one at a time per server, so every phone receives a conversation in `seq` order.

## 3. Additional functionality
**Feature 1: Registration, login and stored history**

- Register / log in over HTTP. Passwords hashed with **bcrypt** (10 rounds); the server returns a **JWT** (7 days) that the phone sends in its `hello`.
- Every message is stored in **PostgreSQL** before it is acked; history and delivery state survive a server restart and are loaded on any device.
- Tables: `users`, `conversations` (DIRECT / GROUP), `conversation_members` (role, delivered/read cursors), `messages` (global increasing id = `seq`).

**Feature 2: Group chat**

- Create a group (3+ people); join, leave, add and remove members. The server checks **membership** on every message (`NOT_MEMBER` otherwise); the sender is taken from the login, never from the message.
- One message is stored once and fanned out to every member's devices, each in its own protocol. A member who was offline catches up exactly once through the sync.

**Also:** live server dashboard (`/dashboard`): online users, connections, frames/s, latency, messages **waiting for delivery**, **duplicates ignored**. App in English and Arabic (right-to-left), works on phones.

## 4. Performance evaluation
**Setup:** server on a Lenovo Legion 5 Pro laptop (Ryzen 7 5800H, Realtek RTL8852AE Wi-Fi 6, Node.js 26), the same laptop used in the demo; speed test run from a second computer (ASUS desktop, Ryzen 7 7700X, Wi-Fi 6E card); home Wi-Fi router, 5 GHz; near = 2 m in the same room, far = 10 m through walls; measured 16 Dec 2026. Metrics 2 and 3 use JSON, 64 characters; Metric 3 runs on the desktop alone. Each result: **10 runs × 200 messages**, mean ± standard deviation. Latency = send → every receiver decoded it (one clock, one process). Throughput = messages per second, all sent at once. Size = WebSocket payload bytes.

**Metric 1: Protocol comparison (JSON vs custom), 64-character message, 1 receiver**

| | JSON | Custom | Difference |
|---|---|---|---|
| Chat frame sent | 177 B | 97 B | −45 % |
| All bytes per delivered message | 756 B | 323 B | −57 % |
| Latency, loopback | 0.065 ± 0.004 ms | 0.072 ± 0.003 ms | +11 % |
| Latency, Wi-Fi near | 3.78 ± 0.22 ms | 3.86 ± 0.24 ms | +2 % |
| Throughput, Wi-Fi near | 6,686 ± 453 msg/s | 5,967 ± 580 msg/s | −11 % |

- Custom is always smaller: a fixed 80 B less per chat, 67–71 % less for acks, receipts and pings.
- On loopback JSON is faster: the engine's native `JSON.stringify` encodes 9.4× faster than our JavaScript binary encoder. On Wi-Fi (near) both protocols take the same time (difference within ± 1 sd): a 100–200 B frame is tiny for an 866 Mbit/s link, so the Wi-Fi round trip dominates and the size saving does not show. Only at 4096 characters does sending time grow (11–12 ms).

**Metric 2: Network conditions (near vs far from the access point)**

| Distance to access point | Latency (ms) | p95 (ms) | Throughput (msg/s) |
|---|---|---|---|
| Near: 2 m, same room | 3.78 | 4.94 | 6,686 |
| Far: 10 m, through walls | 4.32 | 5.22 | 5,711 |

- Far from the router, small messages take 0.5 ms longer (+14 %) and throughput drops 15 %.
- Large messages suffer most: at 4096 characters, burst throughput falls from 2,798 to 1,135 msg/s (−59 %); there the smaller custom frames are 7 % faster (1,218 msg/s).

**Metric 3: Additional functionality, storing in the database vs memory only** (loopback, JSON, 64 characters)

| Storage | Latency (ms) | Throughput (msg/s) |
|---|---|---|
| Memory only (`STORAGE=memory`) | 0.058 ± 0.016 | 28,140 ± 2,394 |
| PostgreSQL (message saved before ack) | 8.66 ± 0.18 | 162 ± 1 |

- Saving each message before the ack costs about 8.6 ms, and throughput falls about 170× (to 162 msg/s): each message is written to PostgreSQL one at a time, which keeps order and makes "Sent" mean "stored". That is the price of no message loss across restarts; 162 msg/s is still far more than a chat between phones needs.
- Also measured on loopback, private vs group: 3 receivers raise latency ≈ 2.9× and halve throughput for both protocols.

**Commands:** `npm --prefix server run bench -- --url ws://<laptop-IP>:3000 --runs 10 --label wifi-near` (and `wifi-far`). Full method and raw data: `docs/performance-results.md`, `server/bench-results/`.

## 5. Repository map and testing

- `protocol/` both protocols + `ChatClient` (P2) · `server/` WebSocket server, routing, heartbeat, dashboard (P1) · `client/` React app (P3) · `backend/` database, login, groups API (P4) · `docs/` protocols, performance, design.
- **Tests:** server 145 (no loss / no duplicates in airplane mode, both protocols, special characters, disconnects), client 29, database smoke test 16 checks. Run with `npm test` in each folder.
