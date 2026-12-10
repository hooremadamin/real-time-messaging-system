# Application-Layer Protocols (Person 2)

Status:
- **Done:** Protocol 1 (JSON) and Protocol 2 (custom binary), selectable per connection. Conversations (direct and group), server sequence numbers, offline sync on reconnect, server-reset detection, duplicate detection, delivery receipts and an application-level keepalive (ping/pong), all tested.
- **Phone side done:** `protocol/src/client.ts` (`ChatClient`), a module the React app imports. It does the re-sending, reconnecting, keepalive, sync and duplicate checks for the app.
- **Measured:** the full protocol comparison over loopback, 10 runs per configuration: [performance-results.md](performance-results.md).
- **Temporary until Person 4's database is merged:** messages live in memory and login uses dev tokens.
- **Still to do:** the same measurements over real Wi-Fi (commands ready in [performance-results.md](performance-results.md#how-to-repeat-on-wi-fi)).

## Where the protocols sit

```
 Application   chat app (Person 3) / database + login (Person 4)
 ─────────────────────────────────────────────────────────────
 Protocol      ProtocolMessage  <── codec ──>  frame          <- this document
 ─────────────────────────────────────────────────────────────
 Transport     WebSocket frames over TCP (Person 1)
```

The WebSocket layer moves frames and never looks inside them. A **codec** turns a frame into a `ProtocolMessage` and back. Everything above it works only with `ProtocolMessage` objects.

The protocol code lives in a top-level `protocol/` folder that **the server and the phone app both import**, so both sides run exactly the same encoder and decoder. It uses only what browsers and Node both have (`Uint8Array`, `DataView`, `TextEncoder`, `crypto.getRandomValues`).

| File | Role |
|---|---|
| `protocol/src/message.ts` | The shared message model: types, builders, validation |
| `protocol/src/codec.ts` | The interface both protocols implement (`encode` / `decode`), plus `frameSize` and `webSocketHeaderSize` |
| `protocol/src/jsonCodec.ts` | Protocol 1: JSON |
| `protocol/src/customCodec.ts` | Protocol 2: custom binary |
| `protocol/src/client.ts` | The phone side (`ChatClient`): outbox, retries, reconnect, keepalive, sync, receipts |
| `protocol/src/index.ts` | One import for the app |
| `server/src/protocols/*.ts` | Thin wrappers: the server's copies of the shared codecs, sending binary frames as Node `Buffer`s |
| `server/src/messaging/protocolHandler.ts` | Picks the protocol, handles each message, stores, forwards, syncs, answers pings |
| `server/src/storage/types.ts` | What the handler needs from storage and login (`MessageStore`, `Authenticator`) |
| `server/src/storage/memoryStore.ts`, `devAuthenticator.ts` | Temporary in-memory versions, until Person 4's are plugged in |

## The message model (shared by both protocols)

Every message = **header** (same for every type) + **body** (depends on the type). This is the encapsulation the protocol adds inside each WebSocket frame. Users and conversations are the numeric ids of Person 4's database; a conversation is a direct chat or a group.

**Header**

| Field | Type | Meaning |
|---|---|---|
| `v` | integer | Protocol version, currently `1`. Any other value is refused with `UNSUPPORTED_VERSION`. |
| `type` | string | One of the 9 types below |
| `id` | UUID | Unique id of this message. For a chat message the sending client generates it and reuses it on every retry, so it also identifies duplicates; it is stored as Person 4's `clientMessageId`. |
| `ts` | integer | Creation time, ms since 1970. For a chat message from the server: when it was stored. |

**Types and bodies** (the code is the type byte of the custom protocol)

| Code | Type | Direction | Body | Meaning |
|---|---|---|---|---|
| 1 | `hello` | client → server | `token`, `since` | First message on every (re)connection. `token` = login JWT. `since` = highest `seq` this device already has (0 = none). |
| 2 | `hello_ok` | server → client | `userId`, `protocol`, `logId` | Login accepted, in this protocol. `logId` (UUID) identifies the server's message log; it changes when the log is replaced. |
| 3 | `chat` | both | `conversationId`, `text`; from the server also `seq`, `from` | A chat message. `seq` and `from` are **set by the server**; a client's values are ignored. |
| 4 | `ack` | server → sender | `ackId`, `seq` | The chat message `ackId` is stored as `seq`; it can no longer be lost. |
| 5 | `error` | server → client | `code`, `reason`, `refId?` | Something was wrong with message `refId`. |
| 6 | `delivered` | both | `conversationId`, `seq`; from the server also `by` | Receipt, cumulative like a TCP ACK: "I have every message of this conversation up to `seq`". The server records it and passes it on to the other members with `by`. |
| 7 | `sync_done` | server → client | `seq` | The offline sync is finished. `seq` = the last message sent in this sync, or, if none, `min(since, highest seq stored)`. |
| 8 | `ping` | client → server | none (header only) | Keepalive, allowed at any time, even before `hello`. |
| 9 | `pong` | server → client | `pingId` | Answer to the ping with id `pingId`. |

Server-only types (a client sending one gets `UNEXPECTED_TYPE`): `hello_ok`, `ack`, `error`, `sync_done`, `pong`. New types are always added at the end, so the existing codes never change.

**Limits:** `text` 0–10 000 characters. `token` 1–4 096 characters. Ids and `seq` are whole numbers up to 2³² − 1, ≥ 1 (`since` and `sync_done.seq` may be 0). Text with a lone UTF-16 surrogate is refused, because UTF-8 cannot carry it and the two protocols would otherwise deliver different text.

### Error codes

The number is the `code` byte of the custom protocol. "Permanent" = what `ChatClient` does when the error refers to one of its own queued chat messages.

| # | Code | Meaning | Client reaction |
|---|---|---|---|
| 0 | `MALFORMED` | The frame could not be decoded at all (bad JSON, truncated binary frame, unknown flags, invalid UTF-8) | Permanent: message marked `failed` |
| 1 | `INVALID` | Decoded, but a field is missing or wrong (or an unknown type) | Permanent: `failed` |
| 2 | `UNSUPPORTED_VERSION` | The version is not 1 | Permanent: `failed` |
| 3 | `UNEXPECTED_TYPE` | A client sent a server-only type | Permanent: `failed` |
| 4 | `NOT_IDENTIFIED` | `chat` or `delivered` before a successful `hello` | Temporary: the ack timer reconnects, and it is re-sent after the sync |
| 5 | `INTERNAL` | The server failed (e.g. the database) | Temporary: re-sent by the ack timer. If it answers the `hello`, the client drops the connection and reconnects |
| 6 | `WRONG_PROTOCOL` | A frame in the other protocol than the connection chose | Permanent: `failed` |
| 7 | `UNAUTHORIZED` | The login token is missing, expired or forged | Reported once as an `error` event; the client stops reconnecting (same token cannot help) |
| 8 | `NOT_MEMBER` | The user is not in that conversation | Permanent: `failed` |

Both protocols decode into a plain object and then run the **same validation** (`validate()` in `message.ts`), so they accept and reject exactly the same messages. Unknown fields are dropped and UUIDs are stored in lower case.

## Rules: reliable delivery (no loss, no duplicates)

TCP is reliable only **while a connection is alive**. A phone in airplane mode does not close its connection: until Person 1's heartbeat removes it (≤ 8 s) the server still sees it as connected, and anything sent to it then is lost. The protocol therefore does not trust live delivery. It relies on storage, sequence numbers and acknowledgements.

**Server side** (`protocolHandler.ts`)
1. **Message id.** Every chat message carries a client-made UUID, kept on every retry.
2. **Store first.** The server stores a chat message before telling anyone about it. Each stored message gets a `seq`, one higher than the previous across the whole server.
3. **Ack.** The sender gets `ack {ackId, seq}` only after the message is stored.
4. **No duplicates on the server.** A message whose `(sender, id)` is already stored is not stored or forwarded again; the sender just gets the same `ack` again.
5. **Live delivery** goes to every connected device of every member, except the sending device, each in its own protocol (the message is encoded at most once per protocol).
6. **Offline sync.** Every `hello` carries `since`. The server answers `hello_ok`, then every stored message of the user's conversations with a higher `seq`, oldest first (read from the store in batches of 500), then `sync_done`. This brings back messages lost on a dead connection. **On a phone's first login `since = 0`, so the sync streams the whole history of every conversation the user is a member of.**
7. **In order.** The server handles `hello`, `chat` and `delivered` one at a time in arrival order, so each connection receives chat messages in increasing `seq` order and no live message can slip in during a sync. A client can therefore simply keep "the highest `seq` I have".
8. **Receipts.** A `delivered {conversationId, seq}` is recorded and passed on to the other members as `delivered {…, by}`. It is cumulative: one receipt covers every earlier message of that conversation.

**Client side** (`ChatClient`)
1. **Outbox.** Every message sent stays in an outbox (saved in `localStorage`) until its `ack` arrives.
2. **Retry with the same id.** No ack within 3 s (`ackTimeoutMs`) → the connection is treated as dead: the client reconnects and re-sends every unacked message with its **same id**.
3. **Never lost silently.** After 5 sends without an ack (`maxAttempts`), or at once on a permanent error, the message is reported `failed`. It stays in `pending()` until `retry(id)` or `discard(id)`.
4. **Outbox after sync.** Queued messages are sent only after `sync_done` (not on `hello_ok`), so the missed history always comes before the phone's own new messages.
5. **No duplicates on the client.** A chat with `seq` ≤ the highest `seq` it has, or an id it has already seen (last 2 000 ids), is ignored.
6. **Own message in the sync = ack.** If an ack was lost and the phone's own message comes back in the sync, that counts as its ack: it is reported as `sent`, never as a new incoming message, and no receipt is sent for it.
7. **Receipts.** The client sends `delivered` for messages from others (not for its own). Receipts for messages received in a sync are sent once, at `sync_done`, one per conversation. A live receipt is kept until a `pong` shows the server has read it; if the connection died first, it is sent again after the next sync.
8. **Server reset.** `since` only means something within one log. The client saves `hello_ok.logId`; if a later `hello_ok` has a different `logId`, the server's log was replaced (new database, in-memory server restarted). As a second check, a `sync_done` whose `seq` is **lower than the client's own `lastSeq`** means the same thing (the server has fewer messages than the phone already had). In both cases the client sets `lastSeq = 0` (saved), clears its seen ids and owed receipts, and reconnects at once (`reconnectNow`), so the next `hello` has `since = 0` and the server re-streams everything. This cannot loop: the new `logId` is saved before reconnecting, and with `lastSeq = 0` a `sync_done.seq` can never be lower.

**Keepalive and dead-connection detection.** Browsers cannot see WebSocket-level pings, so the protocol has its own:
- When nothing has arrived for 10 s (`keepaliveIntervalMs`), the client sends a `ping`. If no frame at all arrives within 3 s after it, the connection is dropped and a new one opened. This catches a phone that only receives and so never waits for an ack.
- The server answers a ping **at once**, outside the one-at-a-time queue and without touching storage, so the round trip measures the network, not the database. The `pong` is encoded in the connection's protocol if it has one, else in the ping's; a ping in the "wrong" protocol is still answered. A keepalive never fails.
- Each `pong` gives the round-trip time (the `rtt` event).
- The client also listens to the browser: the `online` event reconnects at once; when the app comes back to the foreground (`visibilitychange`), it pings if it looks connected, else reconnects.
- A `hello` with no answer within 3 s also counts as a dead connection.

**Why `since` is in `hello`:** with a separate "sync" request, a live message arriving between `hello_ok` and that request would move the device's "highest `seq`" past older messages it had missed, and they would be skipped.

**Known limits:**
- Messages are handled one at a time, so with a database each one waits for the previous one to be stored. That is enough for a LAN chat, but it caps throughput.
- Until Person 4's PostgreSQL store is connected, messages are kept in memory and lost when the server restarts (the phones then notice the new `logId` and sync again from 0).

### Example exchange: B was in airplane mode

```
B → server   hello     {token:"<B's JWT>", since:41}
server → B   hello_ok  {userId:2, protocol:"json", logId:"a1b2…"}
server → B   chat      {conversationId:7, seq:42, from:1, text:"4"}   ← missed while offline
server → B   chat      {conversationId:7, seq:43, from:1, text:"5"}
server → B   sync_done {seq:43}
B → server   delivered {conversationId:7, seq:43}                     ← one receipt for both
server → A   delivered {conversationId:7, seq:43, by:2}
A → server   chat      {id:"…c3", conversationId:7, text:"welcome back"}
server → B   chat      {id:"…c3", conversationId:7, seq:44, from:1, text:"welcome back"}
server → A   ack       {ackId:"…c3", seq:44}
```

## Protocol 1: JSON

One message = one WebSocket **text** frame holding one JSON object, header fields first, then the body fields.

- **Serialization:** `JSON.stringify`. **Deserialization:** `JSON.parse`, then the shared validation. A binary frame or text that is not JSON → `MALFORMED`.
- **Pros:** readable, easy to debug (visible in the browser's network tab), built into every browser, new optional fields are easy to add.
- **Cons:** field names, the UUID (36 characters + quotes) and numbers are sent as text in every message.

**One example per type** (sizes are the exact UTF-8 bytes of these frames):

```jsonc
// hello, 112 B
{"v":1,"type":"hello","id":"3f2b8c1e-9a4d-4f6b-8e2a-1c5d7e9f0a3b","ts":1765440899072,"token":"dev-2","since":41}
// hello_ok, 164 B
{"v":1,"type":"hello_ok","id":"…","ts":1765440899072,"userId":2,"protocol":"json","logId":"a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d"}
// chat, client → server, 115 B
{"v":1,"type":"chat","id":"3f2b8c1e-9a4d-4f6b-8e2a-1c5d7e9f0a3b","ts":1765440899072,"conversationId":7,"text":"hi"}
// chat, server → client (seq and from added by the server), 133 B
{"v":1,"type":"chat","id":"3f2b8c1e-9a4d-4f6b-8e2a-1c5d7e9f0a3b","ts":1765440899072,"conversationId":7,"text":"hi","seq":44,"from":1}
// ack, 139 B
{"v":1,"type":"ack","id":"…","ts":1765440899072,"ackId":"3f2b8c1e-9a4d-4f6b-8e2a-1c5d7e9f0a3b","seq":44}
// error, 202 B
{"v":1,"type":"error","id":"…","ts":1765440899072,"code":"NOT_MEMBER","reason":"you are not a member of conversation 9","refId":"5d0c2e7a-1b3f-4c8d-9e6a-2f4b7c1d0e9a"}
// delivered, client → server, 117 B
{"v":1,"type":"delivered","id":"…","ts":1765440899072,"conversationId":7,"seq":43}
// delivered, server → other members, 124 B
{"v":1,"type":"delivered","id":"…","ts":1765440899072,"conversationId":7,"seq":43,"by":2}
// sync_done, 98 B
{"v":1,"type":"sync_done","id":"…","ts":1765440899072,"seq":43}
// ping, 84 B
{"v":1,"type":"ping","id":"5d0c2e7a-1b3f-4c8d-9e6a-2f4b7c1d0e9a","ts":1765440899072}
// pong, 132 B
{"v":1,"type":"pong","id":"…","ts":1765440899072,"pingId":"5d0c2e7a-1b3f-4c8d-9e6a-2f4b7c1d0e9a"}
```

(`…` stands for a full 36-character UUID; the byte counts are with it.)

## Protocol 2: custom binary

One message = one WebSocket **binary** frame. Field names are never sent: a field's **position** says what it is. All numbers are big-endian (network byte order). Types: `u8`/`u16`/`u32`/`u64` = unsigned 1/2/4/8-byte integers; `uuid` = the UUID's 16 raw bytes; `str16` = `u16` byte length + that many UTF-8 bytes.

**Header: 27 bytes, the same for every type**

| Offset | Size | Field | Encoding |
|---|---|---|---|
| 0 | 1 | version | `u8`, currently `1` |
| 1 | 1 | type | `u8`: 1 hello, 2 hello_ok, 3 chat, 4 ack, 5 error, 6 delivered, 7 sync_done, 8 ping, 9 pong |
| 2 | 1 | flags | bit 0 = the type's optional part is present (chat: `seq`+`from`, error: `refId`, delivered: `by`); other bits, and bit 0 on any other type, must be 0 |
| 3 | 16 | id | `uuid` |
| 19 | 8 | ts | `u64`, ms since 1970 |

**Body: starts at offset 27.** Offsets below are from the start of the frame; `n` = the byte length of the string before it.

| Type | Body layout (offset: field) | Total size |
|---|---|---|
| 1 hello | 27: `since` u32 · 31: `token` str16 (31: length, 33: bytes) | 33 + n |
| 2 hello_ok | 27: `userId` u32 · 31: `protocol` u8 (0 json, 1 custom) · 32: `logId` uuid | 48 |
| 3 chat, flag 0 | 27: `conversationId` u32 · 31: `text` str16 | 33 + n |
| 3 chat, flag 1 | 27: `conversationId` u32 · 31: `seq` u32 · 35: `from` u32 · 39: `text` str16 | 41 + n |
| 4 ack | 27: `ackId` uuid · 43: `seq` u32 | 47 |
| 5 error, flag 0 | 27: `code` u8 (0–8, table above) · 28: `reason` str16 | 30 + n |
| 5 error, flag 1 | 27: `code` u8 · 28: `refId` uuid · 44: `reason` str16 | 46 + n |
| 6 delivered, flag 0 | 27: `conversationId` u32 · 31: `seq` u32 | 35 |
| 6 delivered, flag 1 | 27: `conversationId` u32 · 31: `seq` u32 · 35: `by` u32 | 39 |
| 7 sync_done | 27: `seq` u32 | 31 |
| 8 ping | none: the header alone | 27 |
| 9 pong | 27: `pingId` uuid | 43 |

No total length is sent: the WebSocket frame already marks where a message ends.

**Example:** the client's chat `"hi"` above, 35 bytes in binary (115 in JSON):

```
01 03 00 | 3f2b8c1e 9a4d 4f6b 8e2a 1c5d7e9f0a3b | 0000019b0c7a4800 | 00000007 | 0002 6869
ver type   id (16 bytes)                          ts (8 bytes)       conv = 7   text = "hi"
    flags
```

The same message from the server (flag 1, `seq` 44 = `0x2c`, `from` 1), 43 bytes:

```
01 03 01 | 3f2b…0a3b | 0000019b0c7a4800 | 00000007 | 0000002c | 00000001 | 0002 6869
```

**Decoding is defensive.** Every read checks the frame is long enough. A truncated frame, extra bytes, unknown flags, an unknown type, error code or protocol number, or invalid UTF-8 is refused with an `error`, never a crash. A test feeds 5 000 random frames to the decoder.

- **Pros:** much smaller (no field names; UUID in 16 bytes not 36 characters; numbers in 4 or 8 bytes), fixed positions.
- **Cons:** unreadable without a decoder, both sides must agree exactly on the layout, every incompatible change needs a new version number, and in JavaScript the hand-written encoder is slower than the engine's built-in `JSON.stringify`.

## JSON vs custom, side by side

| | Protocol 1: JSON | Protocol 2: custom binary |
|---|---|---|
| Framing | One WebSocket **text** frame per message | One WebSocket **binary** frame per message |
| Encoding | UTF-8 JSON object, field names in every message | Fixed field positions, big-endian integers, no field names |
| Header size | 84 B for the header alone (a `ping`), varies with the type name and number of digits | Always 27 B |
| Message id (UUID) | 36-character string + quotes + field name | 16 raw bytes |
| Numbers | Decimal text (a timestamp is 13 digits) | `u32` (4 B) or `u64` (8 B) |
| Text | UTF-8 inside a JSON string (quotes, `\n`, `"` escaped) | `u16` length + raw UTF-8 bytes, no escaping |
| Optional fields | Present or absent | Flags bit 0 in the header |
| Extensibility | New optional fields can be added; unknown fields are dropped by the receiver | Layout is fixed; new types go at the end of the type list, other changes need a new version |
| Debuggability | Readable in the browser's network tab and in logs | Needs a decoder (hex dump) |
| Size (measured) | chat 64 chars: 177 B; ack 143 B | chat 64 chars: 97 B (−80 B); ack 47 B. Per delivered message incl. ack and receipts: 756 vs 323 B (−57 %) |
| CPU (measured, Node) | Built-in, native `JSON.stringify` / `JSON.parse`: encode + decode 2.1–4.3x faster | Hand-written `DataView` encoder in JavaScript: slower |
| Validation | Same `validate()` for both: they accept and reject exactly the same messages | ← same |

Full numbers: [performance-results.md](performance-results.md).

## Choosing the protocol

The kind of WebSocket frame says which protocol a message is in: **text frame = JSON, binary frame = custom.** The choice is **per connection**, so phones on different protocols chat with each other: the server decodes each message once and encodes it per recipient.

1. The client picks a protocol by sending its `hello` in it. That becomes the connection's protocol (`hello_ok.protocol` confirms it).
2. Every reply and every message sent to that connection is encoded in its protocol. A frame in the other protocol is refused with `WRONG_PROTOCOL` (sent in the connection's protocol). The check runs in the server's queue, so a chat sent right after a switching hello is judged against the new protocol.
3. A new `hello` in the other protocol switches the connection.
4. Before a successful `hello`, errors are answered in the protocol the client just used.
5. A `ping` is answered in either protocol (see Keepalive).
6. In the app, `chat.setProtocol("custom" | "json")` switches at runtime: the client opens a new connection whose `hello` is in the new protocol, syncs, then re-sends anything not acked yet.

## Performance

Measured on loopback (one machine, 32 configurations × 10 runs × 200 messages): **custom is always smaller on the wire, JSON is faster end-to-end.** Custom saves a fixed 80 B per client chat frame (57 % of all bytes per delivered 64-character message, 1.9 % of the chat frame at 4 096 characters), but its sequential latency is 6–15 % higher and its burst throughput 11–26 % lower, because the built-in JSON codec uses less CPU. Wi-Fi measurements are still to be done.

Methodology, tables, charts, analysis and the Wi-Fi instructions: **[performance-results.md](performance-results.md)**.

## How Person 3 uses ChatClient

The app does not build or parse messages itself: `ChatClient` does all of it, including every rule in "Reliable delivery" above.

```ts
import { ChatClient } from "../../protocol/src/index";

const chat = new ChatClient({
  url: `ws://${location.hostname}:3000`, // the laptop running the server
  token,                                 // from the login API
  protocol: "custom",                    // or "json": a setting in the app
  storageKey: `chat:${username}`,        // one per account on this phone
});

chat.on("status", (s) => setStatus(s));                // "connecting" | "online" | "offline"
chat.on("ready", ({ userId, protocol }) => setMe(userId));
chat.on("message", (m) => addToChat(m));               // {id, conversationId, seq, from, text, ts, fromSync}
chat.on("sent", ({ id, seq }) => markSent(id, seq));
chat.on("failed", ({ id, code, reason }) => markFailed(id)); // show "tap to retry" -> chat.retry(id)
chat.on("delivered", ({ conversationId, seq, by }) => markDeliveredUpTo(conversationId, seq, by));
chat.on("synced", ({ seq }) => hideSpinner());
chat.on("rtt", ({ ms }) => showLatency(ms));
chat.on("error", ({ code }) => { if (code === "UNAUTHORIZED") goToLogin(); });
chat.connect();

// When a chat opens: messages typed but not stored yet (kept across app restarts).
for (const m of chat.pending()) showOutgoing(m); // m.status: "sending" | "failed"

const id = chat.send(conversationId, text); // show it at once as "sending", with this id
chat.retry(id);                             // only for a "failed" one; chat.discard(id) drops it

chat.setProtocol("json");                   // protocol switch from a settings toggle
chat.close();                               // on logout
```

- **Order messages by `seq`.** Your own messages get their `seq` in the `sent` event.
- **History:** on this phone's first login (`since = 0`) the sync streams every stored message of the user's conversations, oldest first, with `fromSync: true`. After that the client only fetches what this phone missed.
- **Network events are automatic:** `online` and `visibilitychange` are handled by the client (`autoNetworkEvents`, default on). No `window.addEventListener` is needed.
- **Receipts are automatic** (`autoDelivered`, default on). To send them only when a chat is actually opened, pass `autoDelivered: false` and call `chat.markDelivered(conversationId, seq)`.
- **Message ids:** the client makes them with `crypto.getRandomValues`, because phones open the app over plain `http://<laptop-IP>`, and `crypto.randomUUID` only exists on `https://` pages.
- **First frame:** the server's first frame, `{"type":"connected",…}`, is the transport's greeting, not a protocol message. The client ignores it.
- **Vite:** importing from `../../protocol` (outside the app folder) works in Vite's dev server only if that folder is allowed. Set `server.fs.allow` to include the repository root.
- **Until Person 4's login is connected:** the server accepts the tokens `dev-1` … `dev-4` and creates direct chats for every pair plus a group of all four. It prints the list at start-up.

**Defaults** (all can be changed in the options): ack timeout 3 s, 5 sends before `failed`, reconnect waits 0.5 / 1 / 2 / 4 / 8 s, keepalive ping after 10 s of silence.

**Tested** (`server/tests/client.test.ts`, both protocols, on Node's browser-style `WebSocket` against the real server), among others:
- chat in order, with sent and delivered receipts;
- the receiver in airplane mode gets exactly the missed messages back; the sender in airplane mode reconnects and re-sends with the same id;
- a lost ack causes no duplicate; with every ack lost, the message coming back in the sync confirms it;
- a message is reported failed after the maximum number of sends, and `retry()` works; `NOT_MEMBER` fails at once;
- the outbox is sent only after `sync_done`; queued messages survive the app being closed;
- keepalive: a silently dead connection is detected and the missed messages come back; a healthy idle one is kept;
- server reset: a phone whose `since` is ahead of the new log, or whose log was replaced by a longer one, starts again from 0 without looping;
- a bad token causes no reconnect loop; storage that throws never breaks the client.

## Still to do

- Plug Person 4's PostgreSQL store and JWT login in behind `MessageStore` / `Authenticator` (`latestSeq` and `logId` included).
- Repeat the comparison over real Wi-Fi ([instructions](performance-results.md#how-to-repeat-on-wi-fi)).
