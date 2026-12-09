# Integrating with the real-time (socket) server

This backend owns **storage, auth and groups**. The socket server owns **live delivery**. The socket code calls the service functions directly (no HTTP between them), and listens to `chatEvents` to push changes to clients.

Everything is exported from [`src/index.ts`](../src/index.ts):

| Export | Use it for |
|---|---|
| `createApp()` | The Express app, to mount on the same HTTP server as Socket.IO |
| `verifyToken(token)` | Authenticating a socket in the handshake → `{ userId, username }` (throws a 401 `AppError`) |
| `messageService.sendMessage({ senderId, conversationId, content, clientMessageId })` | Save a message. Returns `{ message, recipientIds, duplicate }` |
| `messageService.getMissedMessages(userId, { since })` | Offline sync on (re)connect |
| `messageService.acknowledgeDelivery(userId, messageId, conversationId?)` | Client confirmed receipt |
| `messageService.getHistory(conversationId, userId, { before, limit })` | Load older messages |
| `conversationService.getUserConversationIds(userId)` | Rooms to join on connect |
| `conversationService.getMemberIds(conversationId)` | Who should receive something |
| `conversationService.assertMember(conversationId, userId)` | Permission check |
| `userService.touchLastSeen(userId)` | On last disconnect |
| `chatEvents` | Events after every committed change (see below) |
| `AppError` | Errors with `status`, `code` and `message` that you can send to the client |

## Events (`chatEvents`)

| Event | Payload | Suggested socket action |
|---|---|---|
| `message:created` | `{ message, recipientIds }` | emit `message:new` to `user:<id>` for each recipient |
| `conversation:created` | `{ conversation, recipientIds }` | emit to those users; their sockets join room `conv:<id>` |
| `conversation:updated` | `{ conversation, recipientIds }` | emit so UIs refresh name/members |
| `conversation:members-added` | `{ conversationId, members, addedBy }` | optional "X joined" notice |
| `conversation:members-removed` | `{ conversationId, removedUserIds, removedBy }` | tell those users; make their sockets leave `conv:<id>` |

Events fire for changes made over REST too, so the REST endpoints and the socket server stay in sync automatically.

## Example: Socket.IO server

```ts
import http from "node:http";
import { Server } from "socket.io";
import { createApp, verifyToken, messageService, chatEvents, userService, AppError, env } from "./backend/src/index.js";

const server = http.createServer(createApp());
const io = new Server(server, { cors: { origin: "*" } });

// 1. Authenticate every socket with the JWT from login.
io.use((socket, next) => {
  try {
    socket.data.user = verifyToken(socket.handshake.auth?.token);
    next();
  } catch {
    next(new Error("unauthorized"));
  }
});

io.on("connection", async (socket) => {
  const { userId } = socket.data.user;
  socket.join(`user:${userId}`); // one room per user = all their devices

  // 2. Offline sync: push everything missed since the client's last id.
  const since = Number(socket.handshake.auth?.lastMessageId ?? 0);
  let batch = await messageService.getMissedMessages(userId, { since });
  socket.emit("sync", batch);
  while (batch.hasMore) {
    batch = await messageService.getMissedMessages(userId, { since: batch.cursor });
    socket.emit("sync", batch);
  }

  // 3. Sending: persist FIRST, then ack. Broadcasting happens via chatEvents below.
  socket.on("message:send", async (data, ack) => {
    try {
      const { message } = await messageService.sendMessage({
        senderId: userId,
        conversationId: data.conversationId,
        content: data.content,
        clientMessageId: data.clientMessageId,
      });
      ack?.({ ok: true, message });
    } catch (err) {
      const e = err instanceof AppError ? err : { code: "INTERNAL_ERROR", message: "Failed" };
      ack?.({ ok: false, error: { code: e.code, message: e.message } });
    }
  });

  socket.on("message:delivered", ({ messageId, conversationId }) =>
    messageService.acknowledgeDelivery(userId, messageId, conversationId).catch(() => {}),
  );

  socket.on("disconnect", async () => {
    const stillOnline = (await io.in(`user:${userId}`).fetchSockets()).length > 0;
    if (!stillOnline) await userService.touchLastSeen(userId);
  });
});

// 4. Live delivery to every member's devices. Duplicate sends (retries) do not emit.
chatEvents.on("message:created", ({ message, recipientIds }) => {
  for (const id of recipientIds) io.to(`user:${id}`).emit("message:new", message);
});
chatEvents.on("conversation:created", ({ conversation, recipientIds }) => {
  for (const id of recipientIds) io.to(`user:${id}`).emit("conversation:new", conversation);
});
chatEvents.on("conversation:updated", ({ conversation, recipientIds }) => {
  for (const id of recipientIds) io.to(`user:${id}`).emit("conversation:updated", conversation);
});
chatEvents.on("conversation:members-removed", ({ conversationId, removedUserIds }) => {
  for (const id of removedUserIds) io.to(`user:${id}`).emit("conversation:removed", { conversationId });
});

server.listen(env.PORT, "0.0.0.0");
```

Rooms per **user** (`user:<id>`) are the simplest choice: routing uses `recipientIds`, which already respects membership, so a group message only reaches group members and a direct message only reaches its two users.

## Rules for "no loss, no duplication"

**Client side:**
- Generate a `clientMessageId` (e.g. `crypto.randomUUID()`) once per message, and reuse it on every retry.
- Keep the highest `message.id` you have seen (e.g. in `localStorage`) and send it as `lastMessageId` when the socket reconnects.
- Before adding a message to the UI, skip it if its `id` is already shown. A message can arrive both live and in a sync batch around a reconnect.

**Server side:**
- Always call `sendMessage` before telling anyone about a message.
