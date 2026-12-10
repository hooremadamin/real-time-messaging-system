import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { RunningServer } from "../src/app.js";
import type { MemoryStore } from "../src/storage/memoryStore.js";
import { TestClient, newUserId, sleep, startTestServer, waitUntil } from "./helpers.js";

let server: RunningServer;
let store: MemoryStore;
const HEARTBEAT = 200;

before(async () => {
  ({ server, store } = await startTestServer({ heartbeatMs: HEARTBEAT }));
});
after(async () => {
  await server.stop();
});

const login = (userId: number, opts = {}) => TestClient.login(server.port, userId, opts);
const users = (n: number) => Array.from({ length: n }, newUserId);

describe("connections", () => {
  it("supports many simultaneous clients and counts them", async () => {
    const before = server.manager.activeCount;
    const clients = await Promise.all(users(20).map((u) => login(u)));
    assert.equal(server.manager.activeCount, before + 20);
    clients.forEach((c) => c.socket.close());
    await waitUntil(() => server.manager.activeCount === before);
  });

  it("a rejoining client is counted again (close app, open again)", async () => {
    const [u] = users(1);
    const a = await login(u!);
    const count = server.manager.activeCount;
    a.socket.close();
    await waitUntil(() => server.manager.activeCount === count - 1);
    const a2 = await login(u!);
    assert.equal(server.manager.activeCount, count);
    a2.socket.close();
  });
});

describe("one client's disconnection does not affect the others", () => {
  it("abrupt socket kill: others keep chatting, count drops by 1", async () => {
    const [ua, ub, uc] = users(3);
    const ab = store.createConversation([ua!, ub!]);
    const [a, b, c] = await Promise.all([ua!, ub!, uc!].map((u) => login(u)));
    const count = server.manager.activeCount;

    c!.socket.terminate(); // no close handshake, like a closed browser tab
    await waitUntil(() => server.manager.activeCount === count - 1);

    a!.chat(ab, "still alive?");
    await b!.waitFor((m) => m.includes("still alive?"));
    b!.chat(ab, "yes");
    await a!.waitFor((m) => m.includes('"yes"'));
    a!.socket.close();
    b!.socket.close();
  });

  it("silent client (airplane mode: never answers pings) is dropped by the heartbeat within 2 intervals", async () => {
    const [ghost, survivor, peer] = users(3);
    const conv = store.createConversation([survivor!, peer!]);
    const dead = await login(ghost!, { autoPong: false });
    const live = await login(survivor!);
    const count = server.manager.activeCount;
    const started = Date.now();

    await waitUntil(() => server.manager.activeCount === count - 1, HEARTBEAT * 4);
    assert.ok(Date.now() - started <= HEARTBEAT * 2 + 150, "took longer than 2 heartbeat intervals");

    // the survivor is still connected and usable
    const p = await login(peer!);
    p.chat(conv, "hello survivor");
    await live.waitFor((m) => m.includes("hello survivor"));
    dead.socket.terminate();
    live.socket.close();
    p.socket.close();
  });

  it("garbage input from one client does not crash the server or affect others", async () => {
    const [ubad, u1, u2] = users(3);
    const conv = store.createConversation([u1!, u2!]);
    const bad = await login(ubad!);
    const good1 = await login(u1!);
    const good2 = await login(u2!);
    bad.send("{{{ not json");
    bad.send({ v: 1, type: "chat" }); // missing id, ts, conversationId and text
    await bad.waitFor((m) => m.includes("error"));
    good1.chat(conv, "fine");
    await good2.waitFor((m) => m.includes("fine"));
    [bad, good1, good2].forEach((c) => c.socket.close());
  });
});

describe("routing and encapsulation", () => {
  it("a message reaches only the members of its conversation, never a third phone", async () => {
    const [ua, ub, uc] = users(3);
    const ab = store.createConversation([ua!, ub!]);
    const [a, b, c] = await Promise.all([ua!, ub!, uc!].map((u) => login(u)));
    a!.chat(ab, "private");
    await b!.waitFor((m) => m.includes("private"));
    await sleep(100);
    assert.equal(c!.received.filter((m) => m.includes("private")).length, 0);
    assert.equal(a!.messagesOfType("ack").length, 1);
    [a, b, c].forEach((x) => x!.socket.close());
  });

  it("special characters arrive exactly as typed", async () => {
    const [ua, ub] = users(2);
    const conv = store.createConversation([ua!, ub!]);
    const a = await login(ua!);
    const b = await login(ub!);
    const text = 'مرحبا "quotes" {braces} | pipe \\ backslash literal\\n and \\t typed\nreal newline\tand tab';
    const id = a.chat(conv, text);
    const raw = await b.waitFor((m) => m.includes(id));
    assert.equal(JSON.parse(raw).text, text);
    a.socket.close();
    b.socket.close();
  });

  it("burst of messages arrives complete, in order, each as its own frame", async () => {
    const [ua, ub] = users(2);
    const conv = store.createConversation([ua!, ub!]);
    const a = await login(ua!);
    const b = await login(ub!);
    for (let i = 1; i <= 200; i++) a.chat(conv, `n${i}`);
    await waitUntil(() => b.chats().length === 200);
    const texts = b.chats().map((m) => m.text);
    assert.deepEqual(texts, Array.from({ length: 200 }, (_, i) => `n${i + 1}`)); // no gaps, no repeats
    a.socket.close();
    b.socket.close();
  });

  it("two phones sending at the same moment: both messages arrive", async () => {
    const [ua, ub, uc] = users(3);
    const ac = store.createConversation([ua!, uc!]);
    const bc = store.createConversation([ub!, uc!]);
    const [a, b, c] = await Promise.all([ua!, ub!, uc!].map((u) => login(u)));
    a!.chat(ac, "from A");
    b!.chat(bc, "from B");
    await waitUntil(() => c!.chats().length === 2);
    [a, b, c].forEach((x) => x!.socket.close());
  });

  it("a user with two devices gets the message on both", async () => {
    const [multi, sender] = users(2);
    const conv = store.createConversation([multi!, sender!]);
    const phone = await login(multi!);
    const laptop = await login(multi!);
    const s = await login(sender!);
    s.chat(conv, "both");
    await phone.waitFor((m) => m.includes("both"));
    await laptop.waitFor((m) => m.includes("both"));
    [phone, laptop, s].forEach((x) => x.socket.close());
  });
});

describe("monitoring", () => {
  it("/api/metrics reports connections, message counts and rates", async () => {
    const [ua, ub] = users(2);
    const conv = store.createConversation([ua!, ub!]);
    const a = await login(ua!);
    const b = await login(ub!);
    const beforeMetrics = await (await fetch(`http://127.0.0.1:${server.port}/api/metrics`)).json();
    for (let i = 0; i < 10; i++) a.chat(conv, "x");
    await waitUntil(() => b.chats().length === 10);
    const m = await (await fetch(`http://127.0.0.1:${server.port}/api/metrics`)).json();
    assert.ok(m.activeConnections >= 2);
    assert.ok(m.messagesReceived >= beforeMetrics.messagesReceived + 10);
    assert.ok(m.messagesTransmitted >= beforeMetrics.messagesTransmitted + 20); // 10 forwarded + 10 acks
    assert.ok(m.outRatePerSec > 0 && m.bytesOutPerSec > 0);
    assert.ok(Array.isArray(m.connections));
    a.socket.close();
    b.socket.close();
  });

  it("/api/metrics/stream pushes live updates (SSE)", async () => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/metrics/stream`);
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    assert.match(new TextDecoder().decode(value), /^data: \{.*"activeConnections"/);
    await reader.cancel();
  });
});
