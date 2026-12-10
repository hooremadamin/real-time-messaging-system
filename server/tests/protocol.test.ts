import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { RunningServer } from "../src/app.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import {
  build,
  MAX_TEXT_LENGTH,
  MAX_TOKEN_LENGTH,
  MAX_U32,
  newMessageId,
  ProtocolError,
  SERVER_ONLY_TYPES,
  validate,
  type ErrorCode,
  type ProtocolMessage,
} from "../src/protocols/message.js";
import { devToken } from "../src/storage/devAuthenticator.js";
import type { MemoryStore } from "../src/storage/memoryStore.js";
import { TestClient, newUserId, sleep, startTestServer } from "./helpers.js";

/** Asserts that fn throws a ProtocolError with the given code. */
function assertProtocolError(fn: () => unknown, code: ErrorCode) {
  assert.throws(fn, (e: unknown) => e instanceof ProtocolError && e.code === code, `expected ${code}`);
}

const stored = { id: newMessageId(), ts: 1765400000000, conversationId: 7, seq: 42, from: 3, text: "hi" };

describe("message model", () => {
  it("builders produce messages that pass validation unchanged", () => {
    const samples: ProtocolMessage[] = [
      build.hello("dev-1"),
      build.hello("a.jwt.token", 99),
      build.helloOk(1, "json", newMessageId()),
      build.chat(7, "hi"),
      build.storedChat(stored),
      build.ack(newMessageId(), 42),
      build.error("INVALID", "bad", newMessageId()),
      build.error("NOT_MEMBER", "bad"),
      build.delivered(7, 42),
      build.delivered(7, 42, 3),
      build.syncDone(0),
      build.syncDone(42),
      build.ping(),
      build.pong(newMessageId()),
    ];
    for (const m of samples) assert.deepEqual(validate(m), m);
  });

  it("every message gets a different UUID", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => build.chat(1, "x").id));
    assert.equal(ids.size, 1000);
  });

  it("drops fields that are not part of the protocol", () => {
    const decoded = validate({ ...build.chat(1, "hi"), extra: "ignored", password: "x" });
    assert.equal("extra" in decoded, false);
    assert.equal("password" in decoded, false);
  });

  it("rejects wrong version, unknown type and bad header fields", () => {
    const ok = build.chat(1, "hi");
    assertProtocolError(() => validate({ ...ok, v: 2 }), "UNSUPPORTED_VERSION");
    assertProtocolError(() => validate({ ...ok, type: "shout" }), "INVALID");
    assertProtocolError(() => validate({ ...ok, id: "1" }), "INVALID");
    assertProtocolError(() => validate({ ...ok, ts: "yesterday" }), "INVALID");
    assertProtocolError(() => validate({ ...ok, ts: -5 }), "INVALID");
    assertProtocolError(() => validate([ok]), "INVALID");
    assertProtocolError(() => validate(null), "INVALID");
  });

  it("rejects bad body fields, and reports the id of the faulty message", () => {
    const ok = build.chat(1, "hi");
    for (const bad of [
      { ...ok, conversationId: 0 },
      { ...ok, conversationId: 1.5 },
      { ...ok, conversationId: "7" },
      { ...ok, conversationId: MAX_U32 + 1 },
      { ...ok, text: 42 },
      { ...ok, text: "x".repeat(MAX_TEXT_LENGTH + 1) },
      { ...ok, seq: 5 }, // seq without from
      { ...ok, from: 5 }, // from without seq
    ]) {
      assert.throws(
        () => validate(bad),
        (e: unknown) => e instanceof ProtocolError && e.code === "INVALID" && e.refId === ok.id,
        JSON.stringify(bad).slice(0, 80),
      );
    }
    assertProtocolError(() => validate({ ...build.hello("t"), token: "" }), "INVALID");
    assertProtocolError(() => validate({ ...build.hello("t"), token: "x".repeat(MAX_TOKEN_LENGTH + 1) }), "INVALID");
    assertProtocolError(() => validate({ ...build.hello("t"), since: -1 }), "INVALID");
    assertProtocolError(() => validate({ ...build.ack(newMessageId(), 1), seq: 0 }), "INVALID");
    assertProtocolError(() => validate({ ...build.ack(newMessageId(), 1), ackId: "nope" }), "INVALID");
    assertProtocolError(() => validate({ ...build.delivered(1, 1), by: 0 }), "INVALID");
    assertProtocolError(() => validate({ ...build.error("INVALID", "x"), code: "WHATEVER" }), "INVALID");
  });

  it("accepts an empty chat text, the longest text and the largest 32-bit ids", () => {
    validate(build.chat(1, ""));
    validate(build.chat(MAX_U32, "x".repeat(MAX_TEXT_LENGTH)));
    validate(build.storedChat({ ...stored, seq: MAX_U32, from: MAX_U32 }));
  });

  it("keeps UUIDs in lower case", () => {
    const m = build.ack(newMessageId(), 1);
    const upper = validate({ ...m, id: m.id.toUpperCase(), ackId: m.ackId.toUpperCase() });
    assert.equal(upper.id, m.id);
    assert.equal((upper as typeof m).ackId, m.ackId);
  });
});

describe("ping and pong", () => {
  it("a ping is a header only; a pong carries the id of the ping it answers", () => {
    const ping = build.ping();
    assert.deepEqual(Object.keys(ping).sort(), ["id", "ts", "type", "v"]);
    const pong = build.pong(ping.id);
    assert.equal(pong.type, "pong");
    assert.equal(pong.pingId, ping.id);
    assert.notEqual(pong.id, ping.id, "the pong has its own id");
  });

  it("pong is a server-only type, ping is not", () => {
    assert.ok(SERVER_ONLY_TYPES.includes("pong"));
    assert.ok(!SERVER_ONLY_TYPES.includes("ping"));
  });

  it("a pong without a valid pingId is refused, with the pong's id", () => {
    const pong = build.pong(newMessageId());
    for (const bad of [{ ...pong, pingId: "nope" }, { ...pong, pingId: undefined }]) {
      assert.throws(
        () => validate(bad),
        (e: unknown) => e instanceof ProtocolError && e.code === "INVALID" && e.refId === pong.id,
      );
    }
  });

  it("round-trips through the JSON protocol, in the documented shape", () => {
    const ping = build.ping();
    const pong = build.pong(ping.id);
    assert.deepEqual(jsonCodec.decode(jsonCodec.encode(ping)), ping);
    assert.deepEqual(jsonCodec.decode(jsonCodec.encode(pong)), pong);
    assert.deepEqual(Object.keys(JSON.parse(jsonCodec.encode(pong) as string)), ["v", "type", "id", "ts", "pingId"]);
    assert.equal(JSON.parse(jsonCodec.encode(ping) as string).type, "ping");
  });
});

describe("JSON protocol", () => {
  it("encode -> decode gives back the same message", () => {
    const text = 'مرحبا "quotes" {braces} \\ backslash\nnewline\ttab 😀';
    const m = build.storedChat({ ...stored, text });
    const frame = jsonCodec.encode(m);
    assert.equal(typeof frame, "string");
    assert.deepEqual(jsonCodec.decode(frame), m);
  });

  it("puts the header fields first on the wire", () => {
    const frame = jsonCodec.encode(build.chat(1, "hi")) as string;
    assert.deepEqual(Object.keys(JSON.parse(frame)).slice(0, 4), ["v", "type", "id", "ts"]);
  });

  it("rejects text that is not JSON, and binary frames", () => {
    assertProtocolError(() => jsonCodec.decode("{{{"), "MALFORMED");
    assertProtocolError(() => jsonCodec.decode(""), "MALFORMED");
    assertProtocolError(() => jsonCodec.decode(Buffer.from(jsonCodec.encode(build.hello("a")) as string)), "MALFORMED");
  });
});

describe("server speaking the JSON protocol", () => {
  let server: RunningServer;
  let store: MemoryStore;
  before(async () => {
    ({ server, store } = await startTestServer({ heartbeatMs: 1000 }));
  });
  after(async () => {
    await server.stop();
  });
  const login = (userId: number) => TestClient.login(server.port, userId);

  it("hello is answered with hello_ok (user id and protocol), then sync_done", async () => {
    const u = newUserId();
    const a = await login(u);
    const [ok] = a.messagesOfType("hello_ok");
    assert.equal(ok.userId, u);
    assert.equal(ok.protocol, "json");
    assert.equal(a.messagesOfType("sync_done")[0].seq, 0);
    a.socket.close();
  });

  it("a bad login token is refused with UNAUTHORIZED, and the connection stays logged out", async () => {
    const a = await TestClient.connect(server.port);
    const hello = build.hello("not-a-token");
    a.send(hello);
    const err = JSON.parse(await a.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "UNAUTHORIZED");
    assert.equal(err.refId, hello.id);
    a.chat(1, "sneaky");
    await a.waitFor((m) => m.includes("NOT_IDENTIFIED"));
    a.socket.close();
  });

  it("the recipient gets the message with seq and from; the sender gets an ack with the same seq", async () => {
    const [ua, ub] = [newUserId(), newUserId()];
    const conv = store.createConversation([ua, ub]);
    const a = await login(ua);
    const b = await login(ub);
    const id = a.chat(conv, "hello");
    const got = JSON.parse(await b.waitFor((m) => m.includes(id)));
    assert.equal(got.from, ua);
    assert.equal(got.conversationId, conv);
    assert.equal(got.text, "hello");
    const ack = JSON.parse(await a.waitFor((m) => m.includes('"ack"')));
    assert.equal(ack.ackId, id);
    assert.equal(ack.seq, got.seq);
    assert.notEqual(ack.id, id, "the ack is a message of its own, with its own id");
    assert.equal(a.chats().length, 0, "the sending device does not get its own message back");
    a.socket.close();
    b.socket.close();
  });

  it("the sender's other devices get a copy of what it sent", async () => {
    const [ua, ub] = [newUserId(), newUserId()];
    const conv = store.createConversation([ua, ub]);
    const phone = await login(ua);
    const laptop = await login(ua);
    const id = phone.chat(conv, "from my phone");
    const copy = JSON.parse(await laptop.waitFor((m) => m.includes(id)));
    assert.equal(copy.from, ua);
    phone.socket.close();
    laptop.socket.close();
  });

  it("a group message reaches every member's devices", async () => {
    const members = [newUserId(), newUserId(), newUserId(), newUserId()];
    const group = store.createConversation(members);
    const clients = await Promise.all(members.map((u) => login(u)));
    const id = clients[0]!.chat(group, "hi all");
    for (const c of clients.slice(1)) await c.waitFor((m) => m.includes(id));
    clients.forEach((c) => c.socket.close());
  });

  it("a client cannot send in someone else's name, or pick its own seq", async () => {
    const [mallory, victim] = [newUserId(), newUserId()];
    const conv = store.createConversation([mallory, victim]);
    const m = await login(mallory);
    const v = await login(victim);
    const forged = { ...build.chat(conv, "I am the admin"), from: 999, seq: 999999 };
    m.send(forged);
    const got = JSON.parse(await v.waitFor((s) => s.includes(forged.id)));
    assert.equal(got.from, mallory);
    assert.notEqual(got.seq, 999999);
    m.socket.close();
    v.socket.close();
  });

  it("sending to a conversation you are not in is refused with NOT_MEMBER and stored nowhere", async () => {
    const [ua, ub, outsider] = [newUserId(), newUserId(), newUserId()];
    const conv = store.createConversation([ua, ub]);
    const b = await login(ub);
    const o = await login(outsider);
    const before = store.lastSeq;
    const id = o.chat(conv, "let me in");
    const err = JSON.parse(await o.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "NOT_MEMBER");
    assert.equal(err.refId, id);
    await sleep(50);
    assert.equal(b.chats().length, 0);
    assert.equal(store.lastSeq, before);
    b.socket.close();
    o.socket.close();
  });

  it("chat before hello is refused with NOT_IDENTIFIED and is not stored", async () => {
    const anon = await TestClient.connect(server.port);
    const before = store.lastSeq;
    const id = anon.chat(1, "sneaky");
    const err = JSON.parse(await anon.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "NOT_IDENTIFIED");
    assert.equal(err.refId, id);
    assert.equal(store.lastSeq, before);
    anon.socket.close();
  });

  it("invalid messages get an error naming the problem and the message id", async () => {
    const a = await login(newUserId());
    const bad = { ...build.chat(1, "x"), conversationId: "seven" };
    a.send(bad);
    const err = JSON.parse(await a.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "INVALID");
    assert.equal(err.refId, bad.id);
    assert.match(err.reason, /"conversationId"/);
    a.socket.close();
  });

  it("server-only message types sent by a client are refused", async () => {
    const a = await login(newUserId());
    for (const m of [build.ack(newMessageId(), 1), build.syncDone(1), build.helloOk(1, "json", newMessageId())]) a.send(m);
    await sleep(50);
    const codes = a.messagesOfType("error").map((e) => e.code);
    assert.deepEqual(codes, ["UNEXPECTED_TYPE", "UNEXPECTED_TYPE", "UNEXPECTED_TYPE"]);
    a.socket.close();
  });

  it("dev tokens are the only way in for now", async () => {
    const a = await TestClient.connect(server.port);
    a.send(build.hello(devToken(0)));
    await a.waitFor((m) => m.includes("UNAUTHORIZED"));
    a.socket.close();
  });
});
