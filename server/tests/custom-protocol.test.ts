import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { startServer, type RunningServer } from "../src/app.js";
import { customCodec, HEADER_BYTES } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import {
  build,
  MAX_TEXT_LENGTH,
  newMessageId,
  ProtocolError,
  type ErrorCode,
  type ProtocolMessage,
} from "../src/protocols/message.js";
import { TestClient, sleep } from "./helpers.js";

const encode = (m: ProtocolMessage) => customCodec.encode(m) as Buffer;

function assertProtocolError(fn: () => unknown, code: ErrorCode) {
  assert.throws(fn, (e: unknown) => e instanceof ProtocolError && e.code === code, `expected ${code}`);
}

describe("custom protocol: encoding and decoding", () => {
  it("encode -> decode gives back the same message, for every type", () => {
    const samples: ProtocolMessage[] = [
      build.hello("alice"),
      build.helloOk("alice", "json"),
      build.helloOk("alice", "custom"),
      build.chat("bob", "hi"),
      { ...build.chat("bob", "hi"), from: "alice" },
      build.chat("bob", ""),
      build.ack(newMessageId(), 0),
      build.ack(newMessageId(), 4_000_000_000),
      build.error("INVALID", "bad field", newMessageId()),
      build.error("WRONG_PROTOCOL", "no ref id"),
    ];
    for (const m of samples) {
      const frame = customCodec.encode(m);
      assert.ok(Buffer.isBuffer(frame));
      assert.deepEqual(customCodec.decode(frame), m);
    }
  });

  it("keeps any text exactly: Arabic, emoji, quotes, newlines, a leading byte-order mark", () => {
    for (const text of [
      'مرحبا "quotes" {braces} \\ backslash\nnewline\ttab',
      "😀👍🏽 family: 👨‍👩‍👧",
      "﻿starts with a byte-order mark",
      "\u0000 null char",
    ]) {
      const m = { ...build.chat("مستخدم", text), from: "😀user" };
      assert.deepEqual(customCodec.decode(encode(m)), m);
    }
  });

  it("handles the longest allowed text, even when every character takes 3 bytes", () => {
    const m = build.chat("bob", "€".repeat(MAX_TEXT_LENGTH));
    assert.equal(encode(m).length, HEADER_BYTES + 1 + 3 + 2 + 3 * MAX_TEXT_LENGTH);
    assert.deepEqual(customCodec.decode(encode(m)), m);
  });

  it("lays out the header as documented", () => {
    const m = build.chat("bob", "hi");
    const frame = encode(m);
    assert.equal(frame[0], 1, "version");
    assert.equal(frame[1], 3, "type 3 = chat");
    assert.equal(frame[2], 0, "flags: no from");
    assert.equal(frame.subarray(3, 19).toString("hex"), m.id.replace(/-/g, ""));
    assert.equal(frame.readBigUInt64BE(19), BigInt(m.ts));
    // body: to (str8) then text (str16)
    assert.equal(frame[27], 3);
    assert.equal(frame.subarray(28, 31).toString(), "bob");
    assert.equal(frame.readUInt16BE(31), 2);
    assert.equal(frame.subarray(33).toString(), "hi");
    assert.equal(frame.length, 35);
    assert.equal(encode({ ...m, from: "al" })[2], 1, "flags bit 0 = from present");
  });

  it("is smaller than the JSON protocol for the same message", () => {
    const m = { ...build.chat("bob", "hello there"), from: "alice" };
    const binary = encode(m).length;
    const json = Buffer.byteLength(jsonCodec.encode(m) as string);
    assert.ok(binary < json / 2, `binary ${binary} B vs JSON ${json} B`);
  });

  it("refuses text frames", () => {
    assertProtocolError(() => customCodec.decode(jsonCodec.encode(build.hello("a"))), "MALFORMED");
  });

  it("refuses every truncated frame and any extra trailing byte", () => {
    const frame = encode({ ...build.chat("bob", "hello"), from: "alice" });
    for (let len = 0; len < frame.length; len++) {
      assertProtocolError(() => customCodec.decode(frame.subarray(0, len)), "MALFORMED");
    }
    assertProtocolError(() => customCodec.decode(Buffer.concat([frame, Buffer.of(0)])), "MALFORMED");
  });

  it("refuses an unknown version, type, flag, error code or protocol number", () => {
    const patch = (m: ProtocolMessage, offset: number, value: number) => {
      const f = Buffer.from(encode(m));
      f[offset] = value;
      return f;
    };
    const chat = build.chat("bob", "hi");
    assertProtocolError(() => customCodec.decode(patch(chat, 0, 2)), "UNSUPPORTED_VERSION");
    assertProtocolError(() => customCodec.decode(patch(chat, 1, 0)), "INVALID");
    assertProtocolError(() => customCodec.decode(patch(chat, 1, 99)), "INVALID");
    assertProtocolError(() => customCodec.decode(patch(chat, 2, 0x80)), "MALFORMED");
    assertProtocolError(() => customCodec.decode(patch(build.hello("a"), 2, 1)), "MALFORMED");
    assertProtocolError(() => customCodec.decode(patch(build.error("INVALID", "x"), 27, 200)), "INVALID");
    assertProtocolError(() => customCodec.decode(patch(build.helloOk("a", "json"), 27, 7)), "INVALID");
  });

  it("refuses invalid UTF-8 text", () => {
    const f = Buffer.from(encode(build.chat("bob", "hi")));
    f[33] = 0xff;
    assertProtocolError(() => customCodec.decode(f), "MALFORMED");
  });

  it("applies the same field rules as JSON, and reports the message id", () => {
    const m = build.chat("bob", "x");
    const f = Buffer.from(encode(m));
    f[27] = 0; // `to` of length 0 ...
    const noTo = Buffer.concat([f.subarray(0, 28), f.subarray(31)]); // ... and its 3 bytes removed
    assert.throws(
      () => customCodec.decode(noTo),
      (e: unknown) => e instanceof ProtocolError && e.code === "INVALID" && e.refId === m.id,
    );
  });

  it("never crashes on random bytes: every bad frame becomes a ProtocolError", () => {
    for (let i = 0; i < 5000; i++) {
      const f = Buffer.alloc(Math.floor(Math.random() * 60));
      for (let j = 0; j < f.length; j++) f[j] = Math.floor(Math.random() * 256);
      if (f.length > 0 && Math.random() < 0.7) f[0] = 1; // mostly valid version, to get deeper
      try {
        customCodec.decode(f);
      } catch (e) {
        assert.ok(e instanceof ProtocolError, `unexpected ${(e as Error).name}: ${(e as Error).message}`);
      }
    }
  });
});

describe("server with both protocols", () => {
  let server: RunningServer;
  before(async () => {
    server = await startServer({ port: 0, heartbeatMs: 1000 });
  });
  after(async () => {
    await server.stop();
  });

  const binary = (port: number, user: string) => TestClient.login(port, user, { protocol: "custom" });
  const lastBinary = (c: TestClient) => c.receivedBinary[c.receivedBinary.length - 1];

  it("a binary hello makes the connection use the custom protocol", async () => {
    const a = await binary(server.port, "cA");
    const [ok] = a.messagesOfType("hello_ok");
    assert.equal(ok.protocol, "custom");
    assert.equal(lastBinary(a), true);
    a.socket.close();
  });

  it("two binary phones chat, with binary acks", async () => {
    const a = await binary(server.port, "cB1");
    const b = await binary(server.port, "cB2");
    const id = a.chat("cB2", "binary hello");
    const got = JSON.parse(await b.waitFor((m) => m.includes(id)));
    assert.equal(got.text, "binary hello");
    assert.equal(got.from, "cB1");
    assert.equal(lastBinary(b), true);
    const ack = JSON.parse(await a.waitFor((m) => m.includes('"ack"')));
    assert.equal(ack.ackId, id);
    assert.equal(ack.delivered, 1);
    assert.equal(lastBinary(a), true);
    a.socket.close();
    b.socket.close();
  });

  it("a JSON phone and a binary phone can chat both ways", async () => {
    const j = await TestClient.login(server.port, "mixJ");
    const c = await binary(server.port, "mixC");

    const id1 = j.chat("mixC", "from JSON");
    const got1 = JSON.parse(await c.waitFor((m) => m.includes(id1)));
    assert.equal(got1.from, "mixJ");
    assert.equal(lastBinary(c), true, "binary phone receives binary");

    const id2 = c.chat("mixJ", "from binary");
    const got2 = JSON.parse(await j.waitFor((m) => m.includes(id2)));
    assert.equal(got2.from, "mixC");
    assert.equal(lastBinary(j), false, "JSON phone receives text");
    j.socket.close();
    c.socket.close();
  });

  it("a user with a JSON device and a binary device gets the message on both, each in its own protocol", async () => {
    const phone = await binary(server.port, "dual");
    const laptop = await TestClient.login(server.port, "dual");
    const sender = await TestClient.login(server.port, "dualSender");
    const id = sender.chat("dual", "both");
    await phone.waitFor((m) => m.includes(id));
    await laptop.waitFor((m) => m.includes(id));
    assert.equal(lastBinary(phone), true);
    assert.equal(lastBinary(laptop), false);
    const ack = JSON.parse(await sender.waitFor((m) => m.includes('"ack"')));
    assert.equal(ack.delivered, 2);
    [phone, laptop, sender].forEach((x) => x.socket.close());
  });

  it("after a binary hello, a JSON chat is refused with WRONG_PROTOCOL, sent in binary", async () => {
    const a = await binary(server.port, "cWrong");
    a.socket.send(jsonCodec.encode(build.chat("nobody", "x")));
    const err = JSON.parse(await a.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "WRONG_PROTOCOL");
    assert.equal(lastBinary(a), true);
    a.socket.close();
  });

  it("a new hello in the other protocol switches the connection", async () => {
    const a = await binary(server.port, "cSwitch");
    a.socket.send(jsonCodec.encode(build.hello("cSwitch")));
    await a.waitFor((m) => m.includes('"protocol":"json"'));
    a.socket.send(jsonCodec.encode(build.chat("nobody", "now JSON")));
    await a.waitFor((m) => m.includes('"ack"'));
    assert.equal(lastBinary(a), false);
    a.socket.close();
  });

  it("garbage binary before hello gets a binary MALFORMED error, and the server carries on", async () => {
    const bad = await TestClient.connect(server.port, { protocol: "custom" });
    bad.socket.send(Buffer.from([1, 2, 3]));
    const err = JSON.parse(await bad.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "MALFORMED");
    assert.equal(lastBinary(bad), true);
    const a = await binary(server.port, "cAfter1");
    const b = await binary(server.port, "cAfter2");
    const id = a.chat("cAfter2", "still fine");
    await b.waitFor((m) => m.includes(id));
    [bad, a, b].forEach((x) => x.socket.close());
  });

  it("a binary client cannot send in someone else's name either", async () => {
    const mallory = await binary(server.port, "cMallory");
    const victim = await binary(server.port, "cVictim");
    const forged = { ...build.chat("cVictim", "I am the admin"), from: "admin" };
    mallory.send(forged);
    const got = JSON.parse(await victim.waitFor((m) => m.includes(forged.id)));
    assert.equal(got.from, "cMallory");
    mallory.socket.close();
    victim.socket.close();
  });

  it("the same chat is several times smaller on the wire in the custom protocol", async () => {
    const j = await TestClient.login(server.port, "sizeJ");
    const c = await binary(server.port, "sizeC");
    const sender = await TestClient.login(server.port, "sizeS");
    const id1 = sender.chat("sizeJ", "hello there");
    const id2 = sender.chat("sizeC", "hello there");
    await j.waitFor((m) => m.includes(id1));
    await c.waitFor((m) => m.includes(id2));
    await sleep(20);
    const jsonSize = j.receivedSizes[j.receivedSizes.length - 1];
    const binarySize = c.receivedSizes[c.receivedSizes.length - 1];
    assert.ok(binarySize * 2 < jsonSize, `binary ${binarySize} B vs JSON ${jsonSize} B`);
    [j, c, sender].forEach((x) => x.socket.close());
  });
});
