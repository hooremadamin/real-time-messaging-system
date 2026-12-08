# Server & Network Layer (Person 1)

## Architecture
- **Node.js + TypeScript + Express + `ws`**: one HTTP server, WebSocket attached to the same port (3000).
- **Layers** (`server/src/`):
  - `config.ts` – port, heartbeat interval, max frame size (env-overridable)
  - `connections/connectionManager.ts` – registry of live sockets, safe send, heartbeat
  - `socketServer.ts` – WebSocket upgrade, per-socket event handlers
  - `messaging/handler.ts` – **interface** to Person 2 (protocols) and Person 4 (auth/DB)
  - `monitoring/` – `metrics.ts` (counters, rates, latency) and `routes.ts` (JSON, SSE, dashboard)
  - `utils/network.ts` – finds the laptop's LAN IPs
- The transport layer never looks inside a message: it passes text *or binary* frames to a `MessageHandler`.
  This is what lets both application-layer protocols run on the same server.

## Network / Link layer
- Laptop and phones join the same Wi-Fi/hotspot. Server binds to `0.0.0.0`, prints `http://<LAN-IP>:3000` at start-up.
- Phones join by typing the URL (no config on the phone). The built React app is served from the same port.

## Transport layer
- WebSocket = TCP connection with an HTTP upgrade handshake; reliable, ordered, bidirectional.
- Event-driven, single-threaded Node loop: no connection blocks another; a silent or joining client never delays others.
- Each connection has its own `close`/`error` handlers; `unregister` is idempotent; every send is wrapped in try/catch.
- **Dead-connection detection:** server pings every 4 s; a client that missed the previous ping is terminated.
  Airplane mode is therefore removed from the count in ≤ 8 s (rubric: ≈10 s). Closing a tab is detected immediately.
- Max frame 1 MiB; malformed input is answered with an error, never a crash.

## Monitoring
- `GET /dashboard` live page (Server-Sent Events, 1 update/s, no reload).
- `GET /api/metrics` JSON snapshot. Metrics: active/peak connections, messages received/transmitted,
  msg/s and bytes/s (5 s window), avg / p95 / max latency (ping RTT), disconnects, uptime, per-connection table.

## Testing (`npm test`, 12 tests)
- many simultaneous clients; rejoin; abrupt disconnect with others still chatting; silent-client heartbeat removal ≤ 2 intervals;
  garbage input; recipient-only routing; special characters; 200-message burst (no gaps/duplicates); simultaneous sends; multi-device; metrics + SSE.

## Performance: end-to-end latency (`npm run bench`)
- Method: two bot clients in one process (same clock) send N messages through the server; one-way latency = receive − send.
- Report: payload size (e.g. 64 B / 1 KB), N ≥ 200, sequential vs burst, loopback vs real Wi-Fi (fill the table with YOUR numbers).

| Setup | Msgs | Payload | Avg (ms) | p95 (ms) | Throughput (msg/s) |
|---|---|---|---|---|---|
| Loopback, sequential | 500 | 64 B | _measure_ | _measure_ | _measure_ |
| Wi-Fi, laptop→server, sequential | 200 | 64 B | _measure_ | _measure_ | _measure_ |
| Wi-Fi, burst | 200 | 64 B | _measure_ | _measure_ | _measure_ |

## Known limits
- Heartbeat granularity (4 s) trades detection speed vs. overhead.
- Server is a single process: in-memory registry is lost on restart (clients must reconnect; history comes from the DB).
- Messages are only as reliable as the protocol on top: ids, ACKs, de-duplication live in Person 2's layer; storage/replay in Person 4's.
