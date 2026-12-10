import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startServer, type RunningServer } from "../src/app.js";
import { createProtocolHandler } from "../src/messaging/protocolHandler.js";
import { customCodec } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import { build } from "../src/protocols/message.js";
import { devAuthenticator, devToken } from "../src/storage/devAuthenticator.js";
import { MemoryStore } from "../src/storage/memoryStore.js";
import type { Authenticator } from "../src/storage/types.js";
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

for (const protocol of ["json", "custom"] as const) {
  const other = protocol === "json" ? "custom" : "json";
  const codecOf = (name: "json" | "custom") => (name === "json" ? jsonCodec : customCodec);

  describe(`ping / pong keepalive (${protocol} protocol)`, () => {
    /** The pong answering `pingId`, and whether it came in a binary frame. */
    const pongFor = async (c: TestClient, pingId: string) => {
      const frame = await c.waitFor((m) => m.includes('"pong"') && m.includes(pingId));
      return { pong: JSON.parse(frame), binary: c.receivedBinary[c.received.indexOf(frame)] };
    };

    it("is answered before hello, in the ping's protocol", async () => {
      const c = await TestClient.connect(server.port, { protocol });
      const ping = build.ping();
      c.send(ping);
      const { pong, binary } = await pongFor(c, ping.id);
      assert.equal(pong.pingId, ping.id);
      assert.equal(binary, protocol === "custom");
      assert.equal(c.messagesOfType("error").length, 0, "no NOT_IDENTIFIED for a ping");
      c.socket.close();
    });

    it("is answered after hello", async () => {
      const c = await TestClient.login(server.port, newUserId(), { protocol });
      const ping = build.ping();
      c.send(ping);
      const { pong, binary } = await pongFor(c, ping.id);
      assert.equal(pong.pingId, ping.id);
      assert.equal(binary, protocol === "custom");
      c.socket.close();
    });

    it(`sent in the ${other} protocol after hello, is still answered, in the connection's protocol`, async () => {
      const c = await TestClient.login(server.port, newUserId(), { protocol });
      const ping = build.ping();
      c.send(codecOf(other).encode(ping));
      const { pong, binary } = await pongFor(c, ping.id);
      assert.equal(pong.pingId, ping.id);
      assert.equal(binary, protocol === "custom", "the pong uses the session's protocol");
      assert.equal(c.messagesOfType("error").length, 0, "a keepalive is never refused with WRONG_PROTOCOL");
      c.socket.close();
    });
  });

  describe(`switching protocol (${protocol} -> ${other})`, () => {
    it("a chat sent right after the switching hello, without waiting, is accepted", async () => {
      const [ua, ub] = [newUserId(), newUserId()];
      const conv = store.createConversation([ua, ub]);
      const c = await TestClient.login(server.port, ua, { protocol });
      const target = codecOf(other);
      const chat = build.chat(conv, "right after the switch");
      // Both frames go out back to back: the chat reaches the server before its hello is handled.
      c.send(target.encode(build.hello(devToken(ua), c.lastSeq())));
      c.send(target.encode(chat));
      await c.waitFor((m) => m.includes('"ack"') && m.includes(chat.id));
      assert.equal(c.messagesOfType("error").length, 0, "no WRONG_PROTOCOL");
      c.socket.close();
    });
  });
}

describe("a connection that closes while its login is being checked", () => {
  it("is not left registered under the user", async () => {
    // Resolves once verify has returned, so the test waits on that event, not on a guess.
    let verifyDone!: () => void;
    const verified = new Promise<void>((resolve) => (verifyDone = resolve));
    const slowAuth: Authenticator = {
      verify: async (token) => {
        await sleep(100);
        try {
          return await devAuthenticator.verify(token);
        } finally {
          verifyDone();
        }
      },
    };
    const slow = await startServer({ port: 0 }, createProtocolHandler({ store: new MemoryStore(), auth: slowAuth }));
    try {
      const userId = newUserId();
      const c = await TestClient.connect(slow.port);
      c.send(build.hello(devToken(userId), 0));
      await sleep(20);
      c.socket.close(); // gone before verify finishes
      await waitUntil(() => slow.manager.activeCount === 0);
      await verified;
      await sleep(10); // let onHello run the code after its await of verify
      assert.equal(slow.manager.isUserOnline(String(userId)), false, "the closed connection is not bound to the user");
      assert.equal(slow.manager.sendToUser(String(userId), "x"), 0, "nothing is sent to it");
      assert.equal(slow.manager.activeCount, 0);
    } finally {
      await slow.stop();
    }
  });
});

describe("sync_done after a server reset (client's since ahead of the store)", () => {
  let fresh: RunningServer;
  let freshStore: MemoryStore;
  before(async () => {
    ({ server: fresh, store: freshStore } = await startTestServer());
  });
  after(async () => {
    await fresh.stop();
  });
  const syncDone = (c: TestClient) => c.messagesOfType("sync_done")[0];

  it("hello_ok carries the store's logId: the same on every connection to one log, different for a new log", async () => {
    const logIdOf = (c: TestClient) => c.messagesOfType("hello_ok")[0].logId as string;
    const a = await TestClient.login(fresh.port, newUserId());
    const b = await TestClient.login(fresh.port, newUserId(), { protocol: "custom" });
    assert.equal(logIdOf(a), await freshStore.logId());
    assert.equal(logIdOf(b), logIdOf(a), "same log, same id, in either protocol");
    const other = await startTestServer();
    try {
      const c = await TestClient.login(other.server.port, newUserId());
      assert.notEqual(logIdOf(c), logIdOf(a), "a new log (server restarted, new database) has a new id");
      c.socket.close();
    } finally {
      await other.server.stop();
    }
    [a, b].forEach((x) => x.socket.close());
  });

  it("with no messages at all, since = 50 gets sync_done.seq = 0", async () => {
    const c = await TestClient.login(fresh.port, newUserId(), { since: 50 });
    assert.equal(syncDone(c).seq, 0);
    c.socket.close();
  });

  it("with 3 messages, since = 50 gets sync_done.seq <= 3 and no chats; since = 0 gets all three then sync_done = 3", async () => {
    const [ua, ub] = [newUserId(), newUserId()];
    const conv = freshStore.createConversation([ua, ub]);
    const a = await TestClient.login(fresh.port, ua);
    await sendNumbered(a, conv, 1, 3);
    assert.equal(freshStore.lastSeq, 3);

    const ahead = await TestClient.login(fresh.port, ub, { since: 50 });
    assert.equal(ahead.chats().length, 0);
    assert.ok(syncDone(ahead).seq <= 3, "sync_done.seq is below the client's since: the log was reset");

    const again = await TestClient.login(fresh.port, ub, { since: 0 });
    assert.deepEqual(texts(again), numbers(1, 3));
    assert.equal(syncDone(again).seq, 3);
    const order = again.received.map((m) => JSON.parse(m).type).filter((t) => t === "chat" || t === "sync_done");
    assert.deepEqual(order, ["chat", "chat", "chat", "sync_done"]);

    const upToDate = await TestClient.login(fresh.port, ub, { since: 3 });
    assert.equal(syncDone(upToDate).seq, 3, "an up-to-date client is not told to reset");
    [a, ahead, again, upToDate].forEach((x) => x.socket.close());
  });
});
