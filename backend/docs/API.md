# REST API

Base URL: `http://<server-ip>:4000/api`. All bodies are JSON.

**Authentication:** every endpoint except `register`, `login` and `health` needs the header
`Authorization: Bearer <token>`, using the token returned by register/login.

**Errors** always look like this:
```json
{ "error": { "code": "INVALID_CREDENTIALS", "message": "Invalid username or password" } }
```
| Status | Meaning |
|---|---|
| 400 | Invalid input (`VALIDATION_ERROR`, with a `details` array) |
| 401 | Missing, invalid or expired token, or wrong login |
| 403 | Not a member of the conversation, or role too low |
| 404 | Unknown user / conversation / group |
| 409 | Username taken |

## Objects

```jsonc
// User
{ "id": 1, "username": "alice", "displayName": "Alice", "createdAt": "2026-12-09T15:00:00.000Z", "lastSeenAt": null }

// Member (inside a conversation)
{ "userId": 1, "username": "alice", "displayName": "Alice", "role": "OWNER", "joinedAt": "..." }

// Message
{
  "id": 42,                    // global, increasing: use as sync cursor
  "conversationId": 7,
  "senderId": 1,
  "sender": { "id": 1, "username": "alice", "displayName": "Alice" },
  "content": "hello\n\"world\"",
  "clientMessageId": "6f1c...", // what the sender passed, or null
  "createdAt": "..."
}

// Conversation
{
  "id": 7, "type": "GROUP",     // or "DIRECT"
  "name": "Team",               // null for DIRECT
  "createdById": 1, "createdAt": "...", "lastMessageAt": "...",
  "members": [ Member, ... ]
}
```

---

## Auth

### `POST /auth/register`
```json
{ "username": "alice", "password": "secret123", "displayName": "Alice" }
```
- `username`: 3–32 chars, letters/digits/`_.-`, stored lower-case. `password`: 6–72 chars. `displayName` optional.
- **201** `{ "token": "...", "user": User }` · **409** `USERNAME_TAKEN`

### `POST /auth/login`
```json
{ "username": "alice", "password": "secret123" }
```
- **200** `{ "token": "...", "user": User }` · **401** `INVALID_CREDENTIALS` (same error for unknown user or wrong password)

### `GET /auth/me`
- **200** `{ "user": User }`

## Users

### `GET /users?search=al`
Other users (not yourself) to start a chat with. **200** `{ "users": [User] }`

### `GET /users/:userId`
**200** `{ "user": User }`

## Conversations (direct chats and groups)

### `GET /conversations`
Your chat list, most recent activity first.
**200** `{ "conversations": [ Conversation + { "lastMessage": Message | null, "unreadCount": 3 } ] }`

### `POST /conversations/direct`
Open the one-to-one chat with a user (created the first time).
```json
{ "userId": 2 }
```
**201** (created) or **200** (existing): `{ "conversation": Conversation, "created": true }`

### `GET /conversations/:id`
**200** `{ "conversation": Conversation }` · **403** if you are not a member

### `GET /conversations/:id/messages`
History, returned **oldest → newest**.
| Query | Effect |
|---|---|
| *(none)* | latest 50 messages |
| `limit=N` | page size, 1–200 |
| `before=<messageId>` | the page just older than that message (infinite scroll up) |
| `after=<messageId>` | messages newer than that one (catch up a single chat) |

**200** `{ "messages": [Message], "hasMore": true }`

### `POST /conversations/:id/messages`
Send a message (HTTP fallback; the socket server uses the same service function).
```json
{ "content": "any text, kept exactly as typed", "clientMessageId": "uuid-from-client" }
```
- `content`: 1–10 000 chars, not only whitespace. **Not trimmed.**
- `clientMessageId` (optional, recommended): if the same id is sent again, the stored message is returned with `duplicate: true` instead of saving it twice.
- **201** `{ "message": Message, "duplicate": false }` · **200** `{ ..., "duplicate": true }`

### `POST /conversations/:id/read`
```json
{ "messageId": 42 }
```
Marks everything up to that id as read (resets `unreadCount`). **204**

## Groups

Group messages are sent and read with the `/conversations/:id/...` endpoints above (a group's id is its conversation id).

| Action | OWNER | ADMIN | MEMBER |
|---|:-:|:-:|:-:|
| send / read | ✓ | ✓ | ✓ |
| rename | ✓ | ✓ | |
| add members | ✓ | ✓ | |
| remove a MEMBER | ✓ | ✓ | |
| remove an ADMIN | ✓ | | |
| change roles | ✓ | | |

### `POST /groups`
```json
{ "name": "CSEN503 team", "memberIds": [2, 3] }
```
The creator becomes OWNER. **201** `{ "conversation": Conversation }`

### `GET /groups?search=team`
All groups, to discover and join. **200** `{ "groups": [{ "id": 7, "name": "...", "memberCount": 3, "isMember": false, "createdAt": "..." }] }`

### `PATCH /groups/:id`
`{ "name": "New name" }` (OWNER/ADMIN). **200** `{ "conversation": Conversation }`

### `POST /groups/:id/join`
Join a group yourself. Joining twice is harmless. **200** `{ "conversation": Conversation }`

### `POST /groups/:id/leave`
Leave a group. If the owner leaves, the oldest admin (or else the oldest member) becomes owner. If the last member leaves, the group is deleted.
**200** `{ "deleted": false }`

### `POST /groups/:id/members`
`{ "userIds": [4, 5] }` (OWNER/ADMIN). Users already in the group are skipped. **200** `{ "conversation": Conversation }`

### `DELETE /groups/:id/members/:userId`
Remove a participant (see the table above). The owner can't be removed. **200** `{ "conversation": Conversation }`

### `PATCH /groups/:id/members/:userId`
`{ "role": "ADMIN" }` or `{ "role": "MEMBER" }` (OWNER only). **200** `{ "conversation": Conversation }`

## Offline sync

### `GET /sync?since=<messageId>&limit=500`
Every message you missed, across **all** your conversations, oldest first.
- `since` = the highest message id this device already has (0 on a fresh device). Recommended.
- Without `since`, the server uses its own delivery cursors (moved by `/sync/ack`).

**200** `{ "messages": [Message], "cursor": 57, "hasMore": false }`. Store `cursor`. If `hasMore` is true, call again with `since=cursor`.

### `POST /sync/ack`
`{ "messageId": 57 }` → this user has received everything up to 57 (all chats).
`{ "messageId": 57, "conversationId": 7 }` → only that chat. **204**

Typical reconnect flow:
1. Socket reconnects (with the JWT).
2. Client (or the server on its behalf) calls sync with `since = highest id stored locally`.
3. Client adds the messages, skipping any id it already has, and saves the new `cursor`.

## Health

### `GET /health`
**200** `{ "status": "ok", "database": "up" }`. Handy to check that a phone can reach the laptop.
