import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { RunningServer } from "../src/app.js";
import { build } from "../src/protocols/message.js";
import type { MemoryStore } from "../src/storage/memoryStore.js";
import { TestClient, newUserId, sleep, startTestServer, waitUntil } from "./helpers.js";

/**
 * The TA's "no message loss" and "no message duplication" checks: numbered
 * messages 1, 2, 3... are checked for gaps and repeats
 *   A) with all phones online, sent one by one;
 *   B) with the recipient in airplane mode while others send, then back online.
 * Run over both protocols.
 */

const HEARTBEAT = 150;
let server: RunningServer;
let store: MemoryStore;

before(async () => {
  // A small sync batch, so the tests also cover syncs that need several store reads.
  ({ server, store } = await startTestServer({ heartbeatMs: HEARTBEAT }, { syncBatchSize: 3 }));
});
after(async () => {
  await server.stop();
});

const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => String(from + i));
const texts = (c: TestClient, conversationId?: number) =>
  c.chats().filter((m) => conversationId === undefined || m.conversationId === conversationId).map((m) => m.text);

/** Sends numbered messages one by one, each after the previous one was acked. */
async function sendNumbered(sender: TestClient, conversationId: number, from: number, to: number) {
  for (const n of numbers(from, to)) {
    const id = sender.chat(conversationId, n);
    await sender.waitFor((m) => m.includes('"ack"') && m.includes(id));
  }
}

for (const protocol of ["json", "custom"] as const) {
  describe(`no loss, no duplicates (${protocol} protocol)`, () => {
    const login = (userId: number, since = 0) => TestClient.login(server.port, userId, { protocol, since });

    it("A) all phones online, one-by-one sends: 1..20 arrive with no gaps or repeats", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const a = await login(ua);
      const b = await login(ub);
      await sendNumbered(a, conv, 1, 20);
      await waitUntil(() => b.chats().length === 20);
      await sleep(50);
      assert.deepEqual(texts(b), numbers(1, 20));
      a.socket.close();
      b.socket.close();
    });

    it("B) recipient in airplane mode while others send, then back online: 1..10 arrive with no gaps or repeats", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const a = await login(ua);
      const b = await login(ub);

      await sendNumbered(a, conv, 1, 3); // B gets these live
      await waitUntil(() => b.chats().length === 3);
      const since = b.lastSeq();

      // Airplane mode. For a few seconds the server still thinks B is connected:
      // these messages are written to a dead connection and never arrive.
      const connectedBefore = server.manager.activeCount;
      b.goOffline();
      await sendNumbered(a, conv, 4, 6);
      assert.equal(server.manager.activeCount, connectedBefore, "4-6 were sent while the server still counted B as connected");
      // The heartbeat notices B is gone; more messages arrive while it is offline.
      await waitUntil(() => server.manager.activeCount === connectedBefore - 1, HEARTBEAT * 4);
      await sendNumbered(a, conv, 7, 10);

      // Back online: the app reconnects by itself and says what it already has.
      const b2 = await login(ub, since);
      const all = [...texts(b), ...texts(b2)];
      assert.deepEqual(all, numbers(1, 10), "messages 4-6, lost on the dead connection, came back in the sync");
      a.socket.close();
      b.socket.terminate();
      b2.socket.close();
    });

    it("a re-sent message (same id, e.g. its ack was lost) is stored and delivered once, and acked every time", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const a = await login(ua);
      const b = await login(ub);
      const message = build.chat(conv, "only once");
      const before = store.lastSeq;
      for (let i = 0; i < 3; i++) a.send(message);
      await waitUntil(() => a.messagesOfType("ack").length === 3);
      const seqs = a.messagesOfType("ack").map((ack) => ack.seq);
      assert.equal(new Set(seqs).size, 1, "every ack names the same stored message");
      assert.equal(store.lastSeq, before + 1, "stored once");
      await sleep(50);
      assert.deepEqual(texts(b), ["only once"], "delivered once");
      a.socket.close();
      b.socket.close();
    });

    it("reconnecting with an up-to-date `since` re-sends nothing", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const a = await login(ua);
      const b = await login(ub);
      await sendNumbered(a, conv, 1, 5);
      await waitUntil(() => b.chats().length === 5);
      b.socket.close();
      const b2 = await login(ub, b.lastSeq());
      assert.equal(b2.chats().length, 0);
      a.socket.close();
      b2.socket.close();
    });

    it("a new device with since = 0 gets the full history, oldest first", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const a = await login(ua);
      await sendNumbered(a, conv, 1, 8);
      const laptop = await login(ub);
      assert.deepEqual(texts(laptop), numbers(1, 8));
      a.socket.close();
      laptop.socket.close();
    });

    it("group: an offline member gets every missed group message exactly once, and none of them in a direct chat", async () => {
      const [ua, ub, uc] = [newUserId(), newUserId(), newUserId()];
      const group = store.createConversation([ua, ub, uc]);
      const direct = store.createConversation([ua, uc]);
      const a = await login(ua);
      const b = await login(ub);
      const c = await login(uc);
      c.goOffline();
      await sendNumbered(a, group, 1, 4);
      await sendNumbered(b, group, 5, 6);
      await sendNumbered(a, direct, 100, 100);
      const c2 = await login(uc);
      assert.deepEqual(texts(c2, group), numbers(1, 6));
      assert.deepEqual(texts(c2, direct), ["100"]);
      await waitUntil(() => b.chats().length === 4);
      assert.deepEqual(texts(b), numbers(1, 4), "B gets A's group messages, not its own, and not the direct chat");
      [a, b, c2].forEach((x) => x.socket.close());
      c.socket.terminate();
    });

    it("every connection receives chat messages in increasing seq order, sync and live together", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const a = await login(ua);
      await sendNumbered(a, conv, 1, 7); // B will get these from the sync
      const b = await login(ub);
      for (const n of numbers(8, 30)) a.chat(conv, n); // and these live, fast
      await waitUntil(() => b.chats().length === 30);
      const seqs = b.chats().map((m) => m.seq as number);
      assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y));
      assert.deepEqual(texts(b), numbers(1, 30));
      a.socket.close();
      b.socket.close();
    });
  });
}

describe("delivered receipts", () => {
  const login = (userId: number) => TestClient.login(server.port, userId);

  it("are recorded, cumulative, and passed on to the other members with `by`", async () => {
    const [ua, ub] = [newUserId(), newUserId()];
    const conv = store.createConversation([ua, ub]);
    const a = await login(ua);
    const b = await login(ub);
    await sendNumbered(a, conv, 1, 3);
    await waitUntil(() => b.chats().length === 3);
    const last = b.lastSeq();
    b.send(build.delivered(conv, last));
    const receipt = JSON.parse(await a.waitFor((m) => m.includes('"delivered"')));
    assert.deepEqual([receipt.conversationId, receipt.seq, receipt.by], [conv, last, ub]);
    assert.equal(store.deliveredSeq(ub, conv), last);

    b.send(build.delivered(conv, 1)); // an older receipt never moves the cursor back
    await sleep(50);
    assert.equal(store.deliveredSeq(ub, conv), last);
    assert.equal(b.messagesOfType("delivered").length, 0, "the receiving user is not told about its own receipt");
    a.socket.close();
    b.socket.close();
  });

  it("for a conversation the user is not in are refused with NOT_MEMBER", async () => {
    const [ua, ub, outsider] = [newUserId(), newUserId(), newUserId()];
    const conv = store.createConversation([ua, ub]);
    const o = await login(outsider);
    o.send(build.delivered(conv, 1));
    await o.waitFor((m) => m.includes("NOT_MEMBER"));
    o.socket.close();
  });
});
