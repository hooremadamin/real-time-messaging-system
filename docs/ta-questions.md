# TA questions: answers for THIS project, with where the code is

Every answer below is about how our app actually works, with the file to open
when the TA says "show me". Some answers in the generic list we were given do not
fit our project; those are marked **Correction**.

Short names used below:

| Name | File |
|---|---|
| Client | `protocol/src/client.ts` (the `ChatClient` the phone app uses) |
| Handler | `server/src/messaging/protocolHandler.ts` (the server side of both protocols) |
| Store | `server/src/storage/postgresStore.ts` (connects the handler to Person 4's database code) |
| Messages service | `backend/src/services/message.service.ts` |
| Thread logic | `client/src/lib/thread.ts` (what the screen shows for each message) |

## 1. Delivery and reliability

**Q1. The server receives a message but crashes before saving it.**
Nothing is lost silently. The server sends the ack only after the database write
succeeds (Handler `onChat`, line ~140: `store.save(...)` first, then the ack).
With no ack, the phone keeps the message in its outbox, re-sends it after
reconnecting, and shows "Sending…" in the meantime. After `maxAttempts` it shows
"Not sent" with **Retry** and **Remove** buttons (Client, lines ~16 and ~89).
*Tested:* in the browser we stopped the server, sent a message ("Sending…" and the
offline banner showed), restarted it, and the message went out on its own.

**Q2. The server saves it, but the sender never gets the ack.**
The phone re-sends it with the **same id**. The database has a unique key on
(sender, `clientMessageId`), so the second write finds the existing row and
returns it instead of inserting a new one (Messages service, lines ~41–60,
including the race case `P2002`). The sender gets an ack again and the receiver
sees the message once. *Tested:* `npm run smoke:db`, "re-sending the same id
stores nothing new", for both protocols.

**Q3. SENT vs DELIVERED.**
- **Sending** (clock icon): still in the phone's outbox, no ack yet.
- **Sent** (one tick): the server stored it, so the ack carries the database id (seq).
- **Delivered** (two ticks): the other person's phone sent a `delivered` receipt.
- **Delivered to 2 of 3**: in a group, how many members' phones confirmed it.

The words appear next to the icons, so the meaning never depends on colour alone
(Thread logic, `deliveryOf`, line ~103). Receipts are saved in the database
(`lastDeliveredMessageId`), so ticks survive a reload and a server restart.

**Q4. The recipient gets the message but its receipt is lost.**
The server still has the message. The next sync after a reconnect may send it
again, and the phone drops anything it already has: seq at or below its bookmark,
or an id it has already seen (Client, line ~569). The screen also merges by seq
and id (Thread logic, `mergeMessages`, line ~40).

**Q5. Why a database and not memory?** **Correction:** we use **PostgreSQL**
through Prisma, not SQLite. Memory is lost when the server restarts.
*Tested:* we restarted the server twice and the whole chat history was still there.
`MemoryStore` is used only by the automated tests.

**Q6. Idempotency.** Repeating "send message X" has the same effect as doing it
once, because the message id is chosen by the phone (a UUID) and the database
refuses a second row with the same id from the same sender.

## 2. Protocols and JSON

**Q7. HTTP vs WebSocket.** HTTP: the phone asks and the server answers (login,
history, groups under `/api`). WebSocket: one connection stays open after the
handshake, and either side can send at any time (live messages, acks, receipts).

**Q8. Why JSON?** It is readable and built into JavaScript. **Correction:** there
is no Java in our project; both ends are TypeScript. We also wrote a **second,
custom binary protocol** that is smaller (a 20-letter message is 53 bytes against
133 in JSON). Settings shows both sizes, computed with the real encoders.

**Q9 and Q10. Serialization and deserialization.** JSON: `JSON.stringify` and
`JSON.parse` plus checks (`protocol/src/jsonCodec.ts`). Binary: a 27-byte header
(version, type, flags, 16-byte id, 8-byte timestamp) followed by the fields of
each type (`protocol/src/customCodec.ts`).

**Q11. Protocol vs data format.** JSON is only the format. Our protocol is the
rules: the message types (`hello`, `chat`, `ack`, `sync_done`, `delivered`,
`ping`/`pong`, `error`), their order (`hello` before anything else; the outbox is
sent only after `sync_done`), and what each side must do (ack only after saving,
re-send with the same id).

**Q12. Unsupported message type.** The decoder rejects it, and the server answers
with an `error` frame that names the bad message's id. Nothing else runs, and the
connection stays open. A frame in the other protocol gets `WRONG_PROTOCOL`.

## 3. WebSocket and heartbeat

**Q13. Handshake.** An HTTP `GET /ws` request with `Upgrade: websocket`, answered
with `101 Switching Protocols`. After that, our own `hello` (login token,
protocol, bookmark `since`) is the protocol's handshake.

**Q14 and Q15. Ping/pong and heartbeat.** There are two layers:
- The server pings every socket with WebSocket ping frames and drops one that
  missed the previous ping (`server/src/connections/connectionManager.ts`, ~line 119).
- The phone sends a protocol `ping` when nothing has arrived for 10 s, and
  reconnects if nothing comes back (Client, line ~37). This catches airplane mode,
  where the socket still looks open.

The pong also measures the round-trip time shown in Settings.

**Q16. The connection drops.** The status chip changes to "Connecting…" or
"Offline" and a banner explains what this means. The phone reconnects with
growing delays, sends `hello` with `since` = the last seq it has, receives
everything it missed, then sends its outbox.

**Q17. Heartbeat vs ack.** The heartbeat asks "is the line alive?". An ack says
"message X reached stage Y" (stored, or delivered).

## 4. Private and group messaging

**Q18. How does the server know the sender?** From the login token checked in
`hello` (Handler, line ~111), never from the message. The `from` field the
phone sends is ignored and replaced.

**Q19. How does it know the recipients?** **Correction:** a message is addressed
to a **conversation id**, not to a user id. The server looks up that
conversation's members (Store, `getMemberIds`) and sends the message to every
open connection of every member except the sending device.

**Q20, Q22. Stopping outsiders.** Every send, read and receipt first calls
`assertMember(conversationId, userId)`
(`backend/src/services/conversation.service.ts`, line 23). An outsider gets
`NOT_MEMBER` (WebSocket) or 403 (HTTP). *Tested:* smoke test, "a user outside the
chat cannot read it (403)".

**Q21. Private vs group.** The same code handles both: a private chat is a
conversation with exactly two members, and a group is one with a name, roles
(owner, admin, member) and join and leave actions.

## 5. Performance

**Q23. Latency** = time the ack arrives − time the message was sent, measured on
the sending phone, so the two clocks never need to agree
(`server/scripts/latency-bench.ts`; results in `docs/performance-results.md`).

**Q24. Throughput** = messages / seconds (and bytes per second).

**Q25. WebSocket vs polling.** With polling the phone only learns about a message
on its next request (up to one polling interval late), and each request carries
full HTTP headers. WebSocket pushes it at once over the open connection.

## 6. The tricky ones

- **Two users send at the same moment:** the database gives each message its own
  increasing id (seq). Each connection's frames are handled one at a time, in
  order (Handler, line ~86). Every phone sorts by seq, so everyone sees the same order.
- **Same text twice with different ids:** these are two messages. Identity is the
  id, not the content.
- **Messages arrive out of order:** the screen sorts by seq, not by clock time.
  Phone clocks can differ; seq comes from one place, the database.
- **Someone edits the recipient id by hand:** the membership check refuses it (Q20).
- **Authentication vs authorization:** login and JWT say who you are
  (`backend/src/auth/jwt.ts`, passwords hashed with bcrypt in `password.ts`);
  `assertMember` decides what you may read.
- **Does WebSocket guarantee messages are saved?** No. It only carries frames.
  Saving is our code (Q1), and the ack is our proof of it.

## The six flows, in one line each

1. **Private message:** phone `chat` → Handler `onChat` → `store.save` (database) →
   ack to the sender → `chat` to each member's connections.
2. **No duplicates:** the phone makes a UUID → the database's unique
   (sender, clientMessageId) key → a retry returns the existing row → the phone
   skips ids it has seen.
3. **Offline delivery:** saved → recipient offline → recipient reconnects with
   `since` → `missedSince` sends the gap → `sync_done` → shown once.
4. **Group:** create (`POST /api/groups`) → add or join → membership checked on
   every send → `getMemberIds` fan-out.
5. **WebSocket:** handshake → `hello`/`hello_ok` → frames both ways with
   heartbeat → drop → reconnect with `since`.
6. **Acknowledgment:** stored → `ack` (Sent) → receiver shows it → `delivered`
   → saved in the database → sender sees Delivered.
