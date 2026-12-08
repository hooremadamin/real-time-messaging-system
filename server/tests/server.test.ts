import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startServer, type RunningServer } from "../src/app.js";
import { TestClient, sleep, waitUntil } from "./helpers.js";

let server: RunningServer;
const HEARTBEAT = 200;

before(async () => {
  server = await startServer({ port: 0, heartbeatMs: HEARTBEAT });
});
after(async () => {
  await server.stop();
});

describe("connections", () => {
  it("supports many simultaneous clients and counts them", async () => {
    const before = server.manager.activeCount;
    const clients = await Promise.all(Array.from({ length: 20 }, (_, i) => TestClient.login(server.port, `many${i}`)));
    assert.equal(server.manager.activeCount, before + 20);
    clients.forEach((c) => c.socket.close());
    await waitUntil(() => server.manager.activeCount === before);
  });

  it("a rejoining client is counted again (close app, open again)", async () => {
    const a = await TestClient.login(server.port, "rejoin");
    const count = server.manager.activeCount;
    a.socket.close();
    await waitUntil(() => server.manager.activeCount === count - 1);
    const a2 = await TestClient.login(server.port, "rejoin");
    assert.equal(server.manager.activeCount, count);
    a2.socket.close();
  });
});

describe("one client's disconnection does not affect the others", () => {
  it("abrupt socket kill: others keep chatting, count drops by 1", async () => {
    const [a, b, c] = await Promise.all(["dA", "dB", "dC"].map((u) => TestClient.login(server.port, u)));
    const count = server.manager.activeCount;

    c.socket.terminate(); // no close handshake, like a closed browser tab
    await waitUntil(() => server.manager.activeCount === count - 1);

    a.send({ type: "message", id: "1", to: "dB", text: "still alive?" });
    await b.waitFor((m) => m.includes("still alive?"));
    b.send({ type: "message", id: "2", to: "dA", text: "yes" });
    await a.waitFor((m) => m.includes('"yes"'));
    a.socket.close();
    b.socket.close();
  });

  it("silent client (airplane mode: never answers pings) is dropped by the heartbeat within 2 intervals", async () => {
    const dead = await TestClient.login(server.port, "ghost", { autoPong: false });
    const live = await TestClient.login(server.port, "survivor");
    const count = server.manager.activeCount;
    const started = Date.now();

    await waitUntil(() => server.manager.activeCount === count - 1, HEARTBEAT * 4);
    assert.ok(Date.now() - started <= HEARTBEAT * 2 + 150, "took longer than 2 heartbeat intervals");

    // the survivor is still connected and usable
    const peer = await TestClient.login(server.port, "peer");
    peer.send({ type: "message", id: "x", to: "survivor", text: "hello survivor" });
    await live.waitFor((m) => m.includes("hello survivor"));
    dead.socket.terminate();
    live.socket.close();
    peer.socket.close();
  });

  it("garbage input from one client does not crash the server or affect others", async () => {
    const bad = await TestClient.login(server.port, "bad");
    const good1 = await TestClient.login(server.port, "good1");
    const good2 = await TestClient.login(server.port, "good2");
    bad.send("{{{ not json");
    bad.send(JSON.stringify({ type: "message" })); // missing "to"
    await bad.waitFor((m) => m.includes("error"));
    good1.send({ type: "message", id: "1", to: "good2", text: "fine" });
    await good2.waitFor((m) => m.includes("fine"));
    [bad, good1, good2].forEach((c) => c.socket.close());
  });
});

describe("routing and encapsulation", () => {
  it("a message reaches only its recipient, never a third phone", async () => {
    const [a, b, c] = await Promise.all(["rA", "rB", "rC"].map((u) => TestClient.login(server.port, u)));
    a.send({ type: "message", id: "1", to: "rB", text: "private" });
    await b.waitFor((m) => m.includes("private"));
    await sleep(100);
    assert.equal(c.received.filter((m) => m.includes("private")).length, 0);
    assert.equal(a.messagesOfType("ack")[0].delivered, 1);
    [a, b, c].forEach((x) => x.socket.close());
  });

  it("special characters arrive exactly as typed", async () => {
    const a = await TestClient.login(server.port, "sA");
    const b = await TestClient.login(server.port, "sB");
    const text = 'مرحبا "quotes" {braces} | pipe \\ backslash literal\\n and \\t typed\nreal newline\tand tab';
    a.send({ type: "message", id: "s1", to: "sB", text });
    const raw = await b.waitFor((m) => m.includes("s1"));
    assert.equal(JSON.parse(raw).text, text);
    a.socket.close();
    b.socket.close();
  });

  it("burst of messages arrives complete, in order, each as its own frame", async () => {
    const a = await TestClient.login(server.port, "bA");
    const b = await TestClient.login(server.port, "bB");
    for (let i = 1; i <= 200; i++) a.send({ type: "message", id: String(i), to: "bB", text: `n${i}` });
    await waitUntil(() => b.messagesOfType("message").length === 200);
    const ids = b.messagesOfType("message").map((m) => Number(m.id));
    assert.deepEqual(ids, Array.from({ length: 200 }, (_, i) => i + 1)); // no gaps, no repeats
    a.socket.close();
    b.socket.close();
  });

  it("two phones sending at the same moment: both messages arrive", async () => {
    const [a, b, c] = await Promise.all(["pA", "pB", "pC"].map((u) => TestClient.login(server.port, u)));
    a.send({ type: "message", id: "a", to: "pC", text: "from A" });
    b.send({ type: "message", id: "b", to: "pC", text: "from B" });
    await waitUntil(() => c.messagesOfType("message").length === 2);
    [a, b, c].forEach((x) => x.socket.close());
  });

  it("a user with two devices gets the message on both", async () => {
    const phone = await TestClient.login(server.port, "multi");
    const laptop = await TestClient.login(server.port, "multi");
    const sender = await TestClient.login(server.port, "msender");
    sender.send({ type: "message", id: "1", to: "multi", text: "both" });
    await phone.waitFor((m) => m.includes("both"));
    await laptop.waitFor((m) => m.includes("both"));
    [phone, laptop, sender].forEach((x) => x.socket.close());
  });
});

describe("monitoring", () => {
  it("/api/metrics reports connections, message counts and rates", async () => {
    const a = await TestClient.login(server.port, "mA");
    const b = await TestClient.login(server.port, "mB");
    const beforeMetrics = await (await fetch(`http://127.0.0.1:${server.port}/api/metrics`)).json();
    for (let i = 0; i < 10; i++) a.send({ type: "message", id: String(i), to: "mB", text: "x" });
    await waitUntil(() => b.messagesOfType("message").length === 10);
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
