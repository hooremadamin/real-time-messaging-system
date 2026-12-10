# Application-Layer Protocols (Person 2)

Status:
- **Done:** Protocol 1 (JSON) and Protocol 2 (custom binary), selectable per connection. Conversations (direct and group), server sequence numbers, offline sync on reconnect, duplicate detection and delivery receipts, all tested.
- **Temporary until Person 4's database is merged:** messages live in memory and login uses dev tokens.
- **Phone side done:** `protocol/src/client.ts`, a module the React app imports. It does the re-sending, reconnecting, sync and duplicate checks for the app.
- **Still to do:** measurements over real Wi-Fi.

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
| `protocol/src/codec.ts` | The interface both protocols implement: `encode` / `decode` |
| `protocol/src/jsonCodec.ts` | Protocol 1: JSON |
| `protocol/src/customCodec.ts` | Protocol 2: custom binary |
| `protocol/src/client.ts` | The phone side: outbox, retries, reconnect, sync, receipts |
| `protocol/src/index.ts` | One import for the app |
| `server/src/protocols/*.ts` | Thin wrappers: the server's copies of the shared codecs, sending binary frames as Node `Buffer`s |
| `server/src/messaging/protocolHandler.ts` | Picks the protocol, handles each message, stores, forwards, syncs |
| `server/src/storage/types.ts` | What the handler needs from storage and login (`MessageStore`, `Authenticator`) |
| `server/src/storage/memoryStore.ts`, `devAuthenticator.ts` | Temporary in-memory versions, until Person 4's are plugged in |

## The message model (shared by both protocols)

Every message = **header** (same for every type) + **body** (depends on the type). This is the encapsulation the protocol adds inside each WebSocket frame. Users and conversations are the numeric ids of Person 4's database; a conversation is a direct chat or a group.

**Header**

| Field | Type | Meaning |
|---|---|---|
| `v` | integer | Protocol version, currently `1`. Any other value is refused with `UNSUPPORTED_VERSION`. |
| `type` | string | One of the 7 types below |
| `id` | UUID | Unique id of this message. For a chat message the sending client generates it and reuses it on every retry, so it also identifies duplicates; it is stored as Person 4's `clientMessageId`. |
| `ts` | integer | Creation time, ms since 1970. For a chat message from the server: when it was stored. |

**Types and bodies**

| Type | Direction | Body | Meaning |
|---|---|---|---|
| `hello` | client → server | `token`, `since` | First message on every (re)connection. `token` = login JWT. `since` = highest `seq` this device already has (0 = none). |
| `hello_ok` | server → client | `userId`, `protocol` | Login accepted, in this protocol. |
| `chat` | both | `conversationId`, `text`; from the server also `seq`, `from` | A chat message. `seq` and `from` are **set by the server**; a client's values are ignored. |
| `ack` | server → sender | `ackId`, `seq` | The chat message `ackId` is stored as `seq`; it can no longer be lost. |
| `delivered` | both | `conversationId`, `seq`; from the server also `by` | Receipt, cumulative like a TCP ACK: "I have every message of this conversation up to `seq`". The server records it and passes it on to the other members with `by`. |
| `sync_done` | server → client | `seq` | All missed messages have been sent; `seq` = the highest one (or `since` if none). |
| `error` | server → client | `code`, `reason`, `refId?` | Something was wrong with message `refId`. |

**Limits:** `text` 0–10 000 characters. `token` 1–4 096 characters. Ids and `seq` are whole numbers up to 2³² − 1, ≥ 1 (`since` and `sync_done.seq` may be 0).

**Error codes:**
- `MALFORMED`: the frame could not be decoded.
- `INVALID`: a field is missing or wrong.
- `UNSUPPORTED_VERSION`.
- `UNEXPECTED_TYPE`: a client sent a server-only type.
- `NOT_IDENTIFIED`: chat or `delivered` before a successful hello.
- `INTERNAL`.
- `WRONG_PROTOCOL`: a frame in the other protocol than the connection chose.
- `UNAUTHORIZED`: a bad login token.
- `NOT_MEMBER`: the user is not in that conversation.

Both protocols decode into a plain object and then run the **same validation**, so they accept and reject exactly the same messages. Unknown fields are dropped and UUIDs are stored in lower case.

## Rules: reliable delivery (no loss, no duplicates)

TCP is reliable only **while a connection is alive**. A phone in airplane mode does not close its connection: for up to 8 s (Person 1's heartbeat) the server still sees it as connected, and anything sent to it then is lost. The protocol therefore does not trust live delivery. It relies on storage, sequence numbers and acknowledgements:

1. **Store first.** The server stores a chat message before telling anyone about it. Each stored message gets a `seq`, one higher than the previous across the whole server.
2. **Ack and retry.** The sender gets `ack {ackId, seq}`. Until then it keeps the message and re-sends it with the **same `id`** (on a timer, and after reconnecting).
3. **No duplicates.** A message whose `(sender, id)` is already stored is not stored or forwarded again; the sender just gets the same `ack` again.
4. **Live delivery** goes to every connected device of every member, except the sending device.
5. **Sync on reconnect.** Every `hello` carries `since` = the highest `seq` the device has. The server answers `hello_ok`, then every stored message of the user's conversations with a higher `seq`, oldest first, then `sync_done`. This is what brings back messages lost on a dead connection.
6. **In order.** The server handles messages one at a time, so each connection receives chat messages in increasing `seq` order and no live message can slip in during a sync. A client can therefore simply keep "the highest `seq` I have".
7. **Receipts.** The receiving device sends `delivered {conversationId, seq}`; the sender sees `delivered … by` and can show "delivered".

**Why `since` is in `hello`:** with a separate "sync" request, a live message arriving between `hello_ok` and that request would move the device's "highest `seq`" past older messages it had missed, and they would be skipped.

**Known limits:**
- Messages are handled one at a time, so with a database each one waits for the previous one to be stored. That is enough for a LAN chat, but it caps throughput.
- Until Person 4's PostgreSQL store is connected, messages are kept in memory and lost when the server restarts.

### Example exchange: B was in airplane mode

```
B → server   hello     {token:"<B's JWT>", since:41}
server → B   hello_ok  {userId:2, protocol:"json"}
server → B   chat      {conversationId:7, seq:42, from:1, text:"4"}   ← missed while offline
server → B   chat      {conversationId:7, seq:43, from:1, text:"5"}
server → B   sync_done {seq:43}
B → server   delivered {conversationId:7, seq:43}
server → A   delivered {conversationId:7, seq:43, by:2}
A → server   chat      {id:"…c3", conversationId:7, text:"welcome back"}
server → B   chat      {id:"…c3", conversationId:7, seq:44, from:1, text:"welcome back"}
server → A   ack       {ackId:"…c3", seq:44}
```

## Protocol 1: JSON

One message = one WebSocket **text** frame holding one JSON object, header fields first:

```json
{"v":1,"type":"chat","id":"3f2b8c1e-9a4d-4f6b-8e2a-1c5d7e9f0a3b","ts":1765440899072,"conversationId":7,"text":"hi"}
```

- **Serialization:** `JSON.stringify`. **Deserialization:** `JSON.parse`, then the shared validation.
- **Pros:** readable, easy to debug, built into every browser.
- **Cons:** field names, the UUID and numbers are sent as text in every message.

## Protocol 2: custom binary

One message = one WebSocket **binary** frame. Field names are never sent: a field's **position** says what it is. All numbers are big-endian (network byte order).

**Header: 27 bytes, the same for every type**

| Offset | Size | Field | Encoding |
|---|---|---|---|
| 0 | 1 | version | `u8`, currently `1` |
| 1 | 1 | type | `u8`: 1 hello, 2 hello_ok, 3 chat, 4 ack, 5 error, 6 delivered, 7 sync_done |
| 2 | 1 | flags | bit 0 = the type's optional part is present (chat: `seq`+`from`, error: `refId`, delivered: `by`); other bits must be 0 |
| 3 | 16 | id | the UUID's 16 raw bytes |
| 19 | 8 | ts | `u64`, ms since 1970 |

**Body: depends on the type.** `str16` = `u16` byte length + UTF-8 bytes.

| Type | Body, in order |
|---|---|
| hello | `since` u32, `token` str16 |
| hello_ok | `userId` u32, `protocol` u8 (0 json, 1 custom) |
| chat | `conversationId` u32, [`seq` u32, `from` u32 if flag], `text` str16 |
| ack | `ackId` 16 bytes, `seq` u32 |
| error | `code` u8 (position in the error-code list, from 0), [`refId` 16 bytes if flag], `reason` str16 |
| delivered | `conversationId` u32, `seq` u32, [`by` u32 if flag] |
| sync_done | `seq` u32 |

No total length is sent: the WebSocket frame already marks where a message ends.

**Example:** the chat above, 35 bytes in binary and 115 bytes in JSON:

```
01 03 00 | 3f2b8c1e 9a4d 4f6b 8e2a 1c5d7e9f0a3b | 0000019b0c7a4800 | 00000007 | 0002 6869
ver type   id (16 bytes)                          ts (8 bytes)       conv = 7   text = "hi"
    flags
```

**Decoding is defensive.** Every read checks the frame is long enough. A truncated frame, extra bytes, unknown flags, an unknown type, error code or protocol number, or invalid UTF-8 is refused with an `error`, never a crash. A test feeds 5 000 random frames to the decoder.

- **Pros:** much smaller (no field names; UUID in 16 bytes not 36 characters; numbers in 4 or 8 bytes), and fixed positions are quick to read.
- **Cons:** unreadable without a decoder, both sides must agree exactly on the layout, and every change needs a new version number.

### Sizes of the same message

| Message | JSON | Custom |
|---|---|---|
| hello (dev token) | 112 B | 38 B |
| chat `"hi"`, client → server | 115 B | 35 B |
| chat `"hi"`, server → client (with seq, from) | 133 B | 43 B |
| ack | 139 B | 47 B |
| delivered (with by) | 124 B | 39 B |
| sync_done | 98 B | 31 B |

## Choosing the protocol

The kind of WebSocket frame says which protocol a message is in: **text frame = JSON, binary frame = custom.**

1. The client picks a protocol by sending its `hello` in it. That becomes the connection's protocol (`hello_ok.protocol` confirms it).
2. Every reply and every message sent to that connection is encoded in its protocol. A frame in the other protocol is refused with `WRONG_PROTOCOL`.
3. A new `hello` in the other protocol switches the connection.
4. Before a successful `hello`, errors are answered in the protocol the client just used.

The server decodes each message **once** and encodes it **per recipient**, so phones on different protocols can chat with each other.

## First measurements (loopback, one run each)

`npm run bench -- ws://localhost:3000 2000 64 <mode> <protocol>`: 2 000 chat messages with 64 characters of text, from user 1 to user 2, sender and receiver on the laptop itself. One run each, so the numbers are rough; repeat them and measure over real Wi-Fi for the report.

| Protocol | Mode | Chat frame sent | Chat frame received | Avg latency | Throughput |
|---|---|---|---|---|---|
| JSON | sequential | 177 B | 196 B | 0.060 ms | 15 033 msg/s |
| Custom | sequential | 97 B | 105 B | 0.068 ms | 13 634 msg/s |
| JSON | burst | 177 B | 197 B | 19.6 ms | 49 153 msg/s |
| Custom | burst | 97 B | 105 B | 23.3 ms | 34 418 msg/s |

- With 64 characters of text the custom frames are about 45–47 % smaller. For short texts the saving is larger: 35 B vs 115 B for `"hi"`.
- On loopback there is no network, so only processing time counts. There, the built-in `JSON.stringify` / `JSON.parse` keep up with the hand-written binary encoder.
- Over Wi-Fi every byte takes airtime, so the smaller frames should matter more. Measuring that is the next step.

## Using it in the React app (Person 3)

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
chat.on("message", (m) => addToChat(m));               // {id, conversationId, seq, from, text, ts, fromSync}
chat.on("sent", ({ id, seq }) => markSent(id, seq));
chat.on("failed", ({ id, reason }) => markFailed(id)); // show a "tap to retry" -> chat.retry(id)
chat.on("delivered", ({ conversationId, seq, by }) => markDeliveredUpTo(conversationId, seq, by));
chat.on("error", ({ code }) => { if (code === "UNAUTHORIZED") goToLogin(); });
window.addEventListener("online", () => chat.reconnectNow());
chat.connect();

const id = chat.send(conversationId, text); // show it at once as "sending", with this id
```

- **Show `chat.pending()` when a chat opens.** These are the messages typed but not stored yet, saved across app restarts; they are re-sent automatically.
- **Order messages by `seq`.** Your own messages get their `seq` in the `sent` event.
- **Old history** (before this phone's first login) comes from Person 4's history API. The client only brings back what this phone missed.
- **Message ids:** the client makes them with `crypto.getRandomValues`, because phones open the app over plain `http://<laptop-IP>`, and `crypto.randomUUID` only exists on `https://` pages.
- **First frame:** the server's first frame, `{"type":"connected",…}`, is the transport's greeting, not a protocol message. The client ignores it.
- **Vite:** importing from `../../protocol` (outside the app folder) works in Vite's dev server only if that folder is allowed. Set `server.fs.allow` to include the repository root.
- **Until Person 4's login is connected:** the server accepts the tokens `dev-1` … `dev-4` and creates direct chats for every pair plus a group of all four. It prints the list at start-up.

**How a dead connection is noticed.** A phone in airplane mode often still thinks its connection is open. The client notices in two ways:
1. When it sends a message and no ack comes within 3 s, it drops the connection, reconnects and re-sends.
2. The app calls `reconnectNow()` on the browser's `online` event.

After 5 sends with no ack, the message is reported `failed`. It stays in `pending()` until `retry(id)` or `discard(id)`.

**Tested** (`server/tests/client.test.ts`, both protocols, on Node's browser-style `WebSocket` against the real server):
- chat in order, with sent and delivered receipts;
- the receiver in airplane mode gets exactly the missed messages back;
- the sender in airplane mode reconnects and re-sends;
- a lost ack causes no duplicate;
- a message is reported failed after the maximum number of sends, and `retry()` works;
- `NOT_MEMBER` fails at once;
- messages queued while the app is closed are sent on the next start, without re-downloading old ones;
- a bad token causes no reconnect loop.

## Still to do

- Plug Person 4's PostgreSQL store and JWT login in behind `MessageStore` / `Authenticator`.
- Comparison: repeated runs over real Wi-Fi, with short and long texts.
