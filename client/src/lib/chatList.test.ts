import assert from "node:assert/strict";
import { test } from "node:test";
import type { Conversation } from "./api.ts";
import { fromApiMessage, initialsOf, previewText, sortConversations, titleOf, withLastMessage } from "./chatList.ts";

const conv = (over: Partial<Conversation>): Conversation => ({
  id: 1,
  type: "DIRECT",
  name: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  lastMessageAt: null,
  members: [
    { userId: 1, username: "basel", displayName: "Basel", role: "MEMBER" },
    { userId: 2, username: "hoor", displayName: "Hoor", role: "MEMBER" },
  ],
  ...over,
});

test("a direct chat is named after the other person, a group by its name", () => {
  assert.equal(titleOf(conv({}), 1), "Hoor");
  assert.equal(titleOf(conv({}), 2), "Basel");
  assert.equal(titleOf(conv({ type: "GROUP", name: "CSEN503 team" }), 1), "CSEN503 team");
});

test("initials work for one or two words and for Arabic", () => {
  assert.equal(initialsOf("Basel Alkasban"), "BA");
  assert.equal(initialsOf("hoor"), "HO");
  assert.equal(initialsOf("باسل"), "با");
  assert.equal(initialsOf("  "), "?");
});

test("most recent chat first", () => {
  const old = conv({ id: 1, lastMessageAt: "2026-12-10T10:00:00.000Z" });
  const recent = conv({ id: 2, lastMessageAt: "2026-12-14T10:00:00.000Z" });
  const empty = conv({ id: 3, createdAt: "2026-12-12T10:00:00.000Z" });
  assert.deepEqual(sortConversations([old, recent, empty]).map((c) => c.id), [2, 3, 1]);
});

test("a newer message replaces the preview; an older one (late sync) does not", () => {
  const c = withLastMessage(conv({}), { key: "a", seq: 10, conversationId: 1, from: 2, text: "new", ts: Date.parse("2026-12-15T10:00:00Z") });
  assert.equal(c.lastMessage?.content, "new");
  const after = withLastMessage(c, { key: "b", seq: 4, conversationId: 1, from: 2, text: "old", ts: Date.parse("2026-12-01T10:00:00Z") });
  assert.equal(after.lastMessage?.content, "new");
  const sending = withLastMessage(c, { key: "c", conversationId: 1, from: 1, text: "typing now", ts: Date.now(), local: "sending" });
  assert.equal(sending.lastMessage?.content, "typing now", "a message being sent is the newest");
});

test("history messages without a client id get a stable key", () => {
  const m = fromApiMessage({ id: 7, conversationId: 1, senderId: 2, content: "x", clientMessageId: null, createdAt: "2026-12-15T10:00:00.000Z" });
  assert.equal(m.key, "db-7");
  assert.equal(m.seq, 7);
});

test("previews are one line", () => {
  assert.equal(previewText("line one\nline two\t end "), "line one line two end");
});
