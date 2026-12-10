import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startServer, type RunningServer } from "../src/app.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import {
  build,
  MAX_TEXT_LENGTH,
  newMessageId,
  ProtocolError,
  validate,
  type ErrorCode,
  type ProtocolMessage,
} from "../src/protocols/message.js";
import { TestClient, sleep } from "./helpers.js";

/** Asserts that fn throws a ProtocolError with the given code. */
function assertProtocolError(fn: () => unknown, code: ErrorCode) {
  assert.throws(fn, (e: unknown) => e instanceof ProtocolError && e.code === code);
}

describe("message model", () => {
  it("builders produce messages that pass validation unchanged", () => {
    const samples: ProtocolMessage[] = [
      build.hello("alice"),
      build.helloOk("alice", "json"),
      build.chat("bob", "hi"),
      { ...build.chat("bob", "hi"), from: "alice" },
      build.ack(newMessageId(), 2),
      build.error("INVALID", "bad", newMessageId()),
      build.error("MALFORMED", "bad"),
    ];
    for (const m of samples) assert.deepEqual(validate(m), m);
  });

  it("every message gets a different UUID", () => {
    const ids = new Set(Array.from({ length: 1000 }, () => build.chat("bob", "x").id));
    assert.equal(ids.size, 1000);
  });

  it("drops fields that are not part of the protocol", () => {
    const decoded = validate({ ...build.chat("bob", "hi"), extra: "ignored", password: "x" });
    assert.equal("extra" in decoded, false);
    assert.equal("password" in decoded, false);
  });

  it("rejects wrong version, unknown type and bad header fields", () => {
    const ok = build.chat("bob", "hi");
    assertProtocolError(() => validate({ ...ok, v: 2 }), "UNSUPPORTED_VERSION");
    assertProtocolError(() => validate({ ...ok, type: "shout" }), "INVALID");
    assertProtocolError(() => validate({ ...ok, id: "1" }), "INVALID");
    assertProtocolError(() => validate({ ...ok, ts: "yesterday" }), "INVALID");
    assertProtocolError(() => validate({ ...ok, ts: -5 }), "INVALID");
    assertProtocolError(() => validate([ok]), "INVALID");
    assertProtocolError(() => validate(null), "INVALID");
  });

  it("rejects bad body fields, and reports the id of the faulty message", () => {
    const ok = build.chat("bob", "hi");
    for (const bad of [
      { ...ok, to: "" },
      { ...ok, to: "x".repeat(65) },
      { ...ok, text: 42 },
      { ...ok, text: "x".repeat(MAX_TEXT_LENGTH + 1) },
      { ...ok, from: 7 },
    ]) {
      assert.throws(
        () => validate(bad),
        (e: unknown) => e instanceof ProtocolError && e.code === "INVALID" && e.refId === ok.id,
      );
    }
    assertProtocolError(() => validate({ ...build.ack(newMessageId(), 1), delivered: -1 }), "INVALID");
    assertProtocolError(() => validate({ ...build.ack(newMessageId(), 1), ackId: "nope" }), "INVALID");
    assertProtocolError(() => validate({ ...build.error("INVALID", "x"), code: "WHATEVER" }), "INVALID");
  });

  it("accepts an empty chat text and text of exactly the maximum length", () => {
    validate(build.chat("bob", ""));
    validate(build.chat("bob", "x".repeat(MAX_TEXT_LENGTH)));
  });
});

describe("JSON protocol", () => {
  it("encode -> decode gives back the same message", () => {
    const text = 'مرحبا "quotes" {braces} \\ backslash\nnewline\ttab 😀';
    const m = { ...build.chat("bob", text), from: "alice" };
    const frame = jsonCodec.encode(m);
    assert.equal(typeof frame, "string");
    assert.deepEqual(jsonCodec.decode(frame), m);
  });

  it("puts the header fields first on the wire", () => {
    const frame = jsonCodec.encode(build.chat("bob", "hi")) as string;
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
  before(async () => {
    server = await startServer({ port: 0, heartbeatMs: 1000 });
  });
  after(async () => {
    await server.stop();
  });

  it("hello is answered with hello_ok naming the protocol", async () => {
    const a = await TestClient.login(server.port, "pAlice");
    const [ok] = a.messagesOfType("hello_ok");
    assert.equal(ok.userId, "pAlice");
    assert.equal(ok.protocol, "json");
    assert.doesNotThrow(() => validate(ok));
    a.socket.close();
  });

  it("the recipient sees who sent the message, and the sender gets an ack for that id", async () => {
    const a = await TestClient.login(server.port, "pA");
    const b = await TestClient.login(server.port, "pB");
    const id = a.chat("pB", "hello");
    const got = JSON.parse(await b.waitFor((m) => m.includes(id)));
    assert.equal(got.from, "pA");
    assert.equal(got.text, "hello");
    const ack = JSON.parse(await a.waitFor((m) => m.includes('"ack"')));
    assert.equal(ack.ackId, id);
    assert.equal(ack.delivered, 1);
    assert.notEqual(ack.id, id, "the ack is a message of its own, with its own id");
    a.socket.close();
    b.socket.close();
  });

  it("a client cannot send a message in someone else's name", async () => {
    const mallory = await TestClient.login(server.port, "mallory");
    const b = await TestClient.login(server.port, "victim");
    const forged = { ...build.chat("victim", "I am the admin"), from: "admin" };
    mallory.send(forged);
    const got = JSON.parse(await b.waitFor((m) => m.includes(forged.id)));
    assert.equal(got.from, "mallory");
    mallory.socket.close();
    b.socket.close();
  });

  it("ack says delivered: 0 when the recipient is offline", async () => {
    const a = await TestClient.login(server.port, "lonely");
    const id = a.chat("nobody-here", "hello?");
    const ack = JSON.parse(await a.waitFor((m) => m.includes('"ack"')));
    assert.equal(ack.ackId, id);
    assert.equal(ack.delivered, 0);
    a.socket.close();
  });

  it("chat before hello is refused with NOT_IDENTIFIED and is not forwarded", async () => {
    const anon = await TestClient.connect(server.port);
    const b = await TestClient.login(server.port, "target");
    const id = anon.chat("target", "sneaky");
    const err = JSON.parse(await anon.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "NOT_IDENTIFIED");
    assert.equal(err.refId, id);
    await sleep(50);
    assert.equal(b.messagesOfType("chat").length, 0);
    anon.socket.close();
    b.socket.close();
  });

  it("invalid messages get an error naming the problem and the message id", async () => {
    const a = await TestClient.login(server.port, "pBad");
    const bad = { ...build.chat("pB", "x"), to: 123 };
    a.send(bad);
    const err = JSON.parse(await a.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "INVALID");
    assert.equal(err.refId, bad.id);
    assert.match(err.reason, /"to"/);
    a.socket.close();
  });

  it("server-only message types sent by a client are refused", async () => {
    const a = await TestClient.login(server.port, "pFake");
    a.send(build.ack(newMessageId(), 1));
    const err = JSON.parse(await a.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "UNEXPECTED_TYPE");
    a.socket.close();
  });

  it("upper-case ids are accepted and acked in lower case", async () => {
    const a = await TestClient.login(server.port, "pUpper");
    const m = build.chat("nobody", "x");
    a.send({ ...m, id: m.id.toUpperCase() });
    const ack = JSON.parse(await a.waitFor((s) => s.includes('"ack"')));
    assert.equal(ack.ackId, m.id);
    a.socket.close();
  });
});
