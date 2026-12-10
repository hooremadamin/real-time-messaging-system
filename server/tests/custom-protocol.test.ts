import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { RunningServer } from "../src/app.js";
import { frameSize, webSocketHeaderSize } from "../../protocol/src/codec.js";
import { customCodec as sharedCustomCodec } from "../../protocol/src/customCodec.js";
import { jsonCodec as sharedJsonCodec } from "../../protocol/src/jsonCodec.js";
import { customCodec, HEADER_BYTES } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import {
  build,
  MAX_TEXT_LENGTH,
  MAX_U32,
  MESSAGE_TYPES,
  newMessageId,
  ProtocolError,
  type ErrorCode,
  type ProtocolMessage,
} from "../src/protocols/message.js";
import { devToken } from "../src/storage/devAuthenticator.js";
import type { MemoryStore } from "../src/storage/memoryStore.js";
import { TestClient, newUserId, sleep, startTestServer } from "./helpers.js";

const encode = (m: ProtocolMessage) => customCodec.encode(m) as Buffer;

function assertProtocolError(fn: () => unknown, code: ErrorCode) {
  assert.throws(fn, (e: unknown) => e instanceof ProtocolError && e.code === code, `expected ${code}`);
}

const stored = { id: newMessageId(), ts: 1765400000000, conversationId: 7, seq: 42, from: 3, text: "hi" };

describe("custom protocol: encoding and decoding", () => {
  it("encode -> decode gives back the same message, for every type", () => {
    const samples: ProtocolMessage[] = [
      build.hello("dev-1"),
      build.hello("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig", MAX_U32),
      build.helloOk(1, "json", newMessageId()),
      build.helloOk(MAX_U32, "custom", newMessageId()),
      build.chat(7, "hi"),
      build.chat(7, ""),
      build.storedChat(stored),
      build.ack(newMessageId(), 42),
      build.error("INVALID", "bad field", newMessageId()),
      build.error("NOT_MEMBER", "no ref id"),
      build.delivered(7, 42),
      build.delivered(7, 42, 3),
      build.syncDone(0),
      build.syncDone(MAX_U32),
      build.ping(),
      build.pong(newMessageId()),
    ];
    for (const m of samples) {
      const frame = customCodec.encode(m);
      assert.ok(Buffer.isBuffer(frame));
      assert.deepEqual(customCodec.decode(frame), m, m.type);
    }
  });

  it("keeps any text exactly: Arabic, emoji, quotes, newlines, a leading byte-order mark", () => {
    for (const text of [
      'مرحبا "quotes" {braces} | pipe \\ backslash literal\\n and \\t typed\nreal newline\ttab',
      "😀👍🏽 family: 👨‍👩‍👧",
      "﻿starts with a byte-order mark",
      "\u0000 null char",
    ]) {
      const m = build.storedChat({ ...stored, text });
      assert.deepEqual(customCodec.decode(encode(m)), m);
    }
  });

  it("handles the longest allowed text, even when every character takes 3 bytes", () => {
    const m = build.chat(1, "€".repeat(MAX_TEXT_LENGTH));
    assert.equal(encode(m).length, HEADER_BYTES + 4 + 2 + 3 * MAX_TEXT_LENGTH);
    assert.deepEqual(customCodec.decode(encode(m)), m);
  });

  it("lays out a chat message as documented", () => {
    const m = build.chat(7, "hi");
    const frame = encode(m);
    assert.equal(frame[0], 1, "version");
    assert.equal(frame[1], 3, "type 3 = chat");
    assert.equal(frame[2], 0, "flags: no seq/from");
    assert.equal(frame.subarray(3, 19).toString("hex"), m.id.replace(/-/g, ""));
    assert.equal(frame.readBigUInt64BE(19), BigInt(m.ts));
    assert.equal(frame.readUInt32BE(27), 7, "conversationId");
    assert.equal(frame.readUInt16BE(31), 2, "text length");
    assert.equal(frame.subarray(33).toString(), "hi");
    assert.equal(frame.length, 35);

    const out = encode(build.storedChat({ ...stored, conversationId: 7, seq: 42, from: 3, text: "hi" }));
    assert.equal(out[2], 1, "flags bit 0 = seq and from present");
    assert.equal(out.readUInt32BE(31), 42, "seq");
    assert.equal(out.readUInt32BE(35), 3, "from");
    assert.equal(out.length, 43);
  });

  it("is several times smaller than the JSON protocol for the same message", () => {
    const m = build.storedChat({ ...stored, text: "hello there" });
    const binary = encode(m).length;
    const json = Buffer.byteLength(jsonCodec.encode(m) as string);
    assert.ok(binary * 2 < json, `binary ${binary} B vs JSON ${json} B`);
  });

  it("refuses text frames", () => {
    assertProtocolError(() => customCodec.decode(jsonCodec.encode(build.hello("a"))), "MALFORMED");
  });

  it("refuses every truncated frame and any extra trailing byte, for every type", () => {
    for (const m of [build.hello("dev-1", 5), build.storedChat(stored), build.error("INVALID", "x", newMessageId()), build.delivered(1, 2, 3)]) {
      const frame = encode(m);
      for (let len = 0; len < frame.length; len++) {
        assertProtocolError(() => customCodec.decode(frame.subarray(0, len)), "MALFORMED");
      }
      assertProtocolError(() => customCodec.decode(Buffer.concat([frame, Buffer.of(0)])), "MALFORMED");
    }
  });

  it("refuses an unknown version, type, flag, error code or protocol number", () => {
    const patch = (m: ProtocolMessage, offset: number, value: number) => {
      const f = Buffer.from(encode(m));
      f[offset] = value;
      return f;
    };
    const chat = build.chat(1, "hi");
    assertProtocolError(() => customCodec.decode(patch(chat, 0, 2)), "UNSUPPORTED_VERSION");
    assertProtocolError(() => customCodec.decode(patch(chat, 1, 0)), "INVALID");
    assertProtocolError(() => customCodec.decode(patch(chat, 1, 99)), "INVALID");
    assertProtocolError(() => customCodec.decode(patch(chat, 2, 0x80)), "MALFORMED");
    assertProtocolError(() => customCodec.decode(patch(build.hello("a"), 2, 1)), "MALFORMED");
    assertProtocolError(() => customCodec.decode(patch(build.error("INVALID", "x"), 27, 200)), "INVALID");
    assertProtocolError(() => customCodec.decode(patch(build.helloOk(1, "json", newMessageId()), 31, 7)), "INVALID");
  });

  it("keeps the type codes 1..7 unchanged; ping is 8 and pong is 9", () => {
    const expected = ["hello", "hello_ok", "chat", "ack", "error", "delivered", "sync_done", "ping", "pong"];
    assert.deepEqual([...MESSAGE_TYPES], expected);
    const samples: ProtocolMessage[] = [
      build.hello("a"),
      build.helloOk(1, "json", newMessageId()),
      build.chat(1, "x"),
      build.ack(newMessageId(), 1),
      build.error("INVALID", "x"),
      build.delivered(1, 1),
      build.syncDone(0),
      build.ping(),
      build.pong(newMessageId()),
    ];
    samples.forEach((m, i) => assert.equal(encode(m)[1], i + 1, m.type));
  });

  it("a ping is the 27-byte header alone, a pong adds the 16-byte ping id", () => {
    const ping = build.ping();
    const pingFrame = encode(ping);
    assert.equal(HEADER_BYTES, 27);
    assert.equal(pingFrame.length, HEADER_BYTES);
    assert.equal(pingFrame[1], 8);
    assert.equal(pingFrame[2], 0, "no flags");

    const pong = build.pong(ping.id);
    const pongFrame = encode(pong);
    assert.equal(pongFrame.length, HEADER_BYTES + 16);
    assert.equal(pongFrame[1], 9);
    assert.equal(pongFrame.subarray(27).toString("hex"), ping.id.replace(/-/g, ""));
    assert.deepEqual(customCodec.decode(pongFrame), pong);

    assertProtocolError(() => customCodec.decode(Buffer.concat([pingFrame, Buffer.of(0)])), "MALFORMED");
    assertProtocolError(() => customCodec.decode(pongFrame.subarray(0, pongFrame.length - 1)), "MALFORMED");
    const flagged = Buffer.from(pingFrame);
    flagged[2] = 1;
    assertProtocolError(() => customCodec.decode(flagged), "MALFORMED");
  });

  it("reports the message id when refusing an unknown type or version", () => {
    const m = build.chat(1, "hi");
    for (const [offset, value, code] of [
      [1, 99, "INVALID"],
      [1, 0, "INVALID"],
      [0, 2, "UNSUPPORTED_VERSION"],
    ] as const) {
      const f = Buffer.from(encode(m));
      f[offset] = value;
      assert.throws(
        () => customCodec.decode(f),
        (e: unknown) => e instanceof ProtocolError && e.code === code && e.refId === m.id,
        `${offset}=${value}`,
      );
    }
    // Too short to hold an id: still refused, just without one.
    assert.throws(
      () => customCodec.decode(Buffer.of(1, 99, 0)),
      (e: unknown) => e instanceof ProtocolError && e.code === "INVALID" && e.refId === undefined,
    );
  });

  it("refuses to encode an unknown type, error code or protocol instead of writing garbage", () => {
    const bogus = (m: ProtocolMessage, patch: Record<string, unknown>) => ({ ...m, ...patch }) as unknown as ProtocolMessage;
    assertProtocolError(() => customCodec.encode(bogus(build.chat(1, "x"), { type: "shout" })), "INVALID");
    assertProtocolError(() => customCodec.encode(bogus(build.error("INVALID", "x"), { code: "WHATEVER" })), "INVALID");
    assertProtocolError(() => customCodec.encode(bogus(build.helloOk(1, "json", newMessageId()), { protocol: "xml" })), "INVALID");
  });

  it("frameSize gives the exact bytes on the wire for both protocols", () => {
    for (const m of [build.ping(), build.pong(newMessageId()), build.storedChat({ ...stored, text: "مرحبا 😀" }), build.hello("dev-1", 5)]) {
      assert.equal(frameSize(sharedCustomCodec, m), encode(m).length, m.type);
      assert.equal(frameSize(sharedJsonCodec, m), Buffer.byteLength(jsonCodec.encode(m) as string, "utf8"), m.type);
    }
    assert.equal(frameSize(sharedCustomCodec, build.ping()), HEADER_BYTES);
  });

  it("webSocketHeaderSize follows RFC 6455 (2, 4 or 10 bytes, plus 4 for the client's mask)", () => {
    assert.equal(webSocketHeaderSize(125, false), 2);
    assert.equal(webSocketHeaderSize(126, false), 4);
    assert.equal(webSocketHeaderSize(65535, true), 8);
    assert.equal(webSocketHeaderSize(65536, false), 10);
    // A typical chat: JSON is over 125 bytes, custom is not, so their headers differ.
    const chat = build.storedChat({ ...stored, text: "see you at the library at 5?" });
    assert.ok(frameSize(sharedJsonCodec, chat) > 125 && frameSize(sharedCustomCodec, chat) <= 125);
  });

  it("hello_ok carries the logId in both protocols (16 bytes in the custom one)", () => {
    const logId = newMessageId();
    const m = build.helloOk(7, "custom", logId);
    assert.equal((customCodec.decode(encode(m)) as { logId: string }).logId, logId);
    assert.equal((jsonCodec.decode(jsonCodec.encode(m)) as { logId: string }).logId, logId);
    assert.equal(encode(m).length, HEADER_BYTES + 4 + 1 + 16);
    const { logId: _, ...withoutLogId } = m;
    assertProtocolError(() => jsonCodec.decode(JSON.stringify(withoutLogId)), "INVALID");
  });

  it("a lone UTF-16 surrogate is refused by both protocols alike (UTF-8 cannot carry it)", () => {
    for (const bad of ["a\ud800b", "end\ud83d", "\ude00start"]) {
      const chat = build.chat(1, bad);
      assertProtocolError(() => jsonCodec.decode(JSON.stringify(chat)), "INVALID");
      assertProtocolError(() => customCodec.encode(chat), "INVALID");
    }
    // Proper pairs (emoji) are fine and arrive the same in both.
    const ok = build.storedChat({ ...stored, text: "a😀b👍🏽" });
    assert.equal((customCodec.decode(encode(ok)) as { text: string }).text, "a😀b👍🏽");
    assert.equal((jsonCodec.decode(jsonCodec.encode(ok)) as { text: string }).text, "a😀b👍🏽");
  });

  it("refuses invalid UTF-8 text", () => {
    const f = Buffer.from(encode(build.chat(1, "hi")));
    f[33] = 0xff;
    assertProtocolError(() => customCodec.decode(f), "MALFORMED");
  });

  it("applies the same field rules as JSON, and reports the message id", () => {
    const m = build.chat(1, "x");
    const f = Buffer.from(encode(m));
    f.writeUInt32BE(0, 27); // conversationId 0 is not allowed
    assert.throws(
      () => customCodec.decode(f),
      (e: unknown) => e instanceof ProtocolError && e.code === "INVALID" && e.refId === m.id,
    );
  });

  it("never crashes on random bytes: every bad frame becomes a ProtocolError", () => {
    for (let i = 0; i < 5000; i++) {
      const f = Buffer.alloc(Math.floor(Math.random() * 60));
      for (let j = 0; j < f.length; j++) f[j] = Math.floor(Math.random() * 256);
      if (f.length > 0 && Math.random() < 0.7) f[0] = 1; // mostly valid version, to get deeper
      if (f.length > 2 && Math.random() < 0.5) f[2] = 0; // and valid flags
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
  let store: MemoryStore;
  before(async () => {
    ({ server, store } = await startTestServer({ heartbeatMs: 1000 }));
  });
  after(async () => {
    await server.stop();
  });

  const binary = (user: number, since = 0) => TestClient.login(server.port, user, { protocol: "custom", since });
  const json = (user: number) => TestClient.login(server.port, user);
  const lastBinary = (c: TestClient) => c.receivedBinary[c.receivedBinary.length - 1];
  const pair = () => {
    const [a, b] = [newUserId(), newUserId()];
    return { a, b, conv: store.createConversation([a, b]) };
  };

  it("a binary hello makes the connection use the custom protocol, sync included", async () => {
    const u = newUserId();
    const a = await binary(u);
    const [ok] = a.messagesOfType("hello_ok");
    assert.equal(ok.protocol, "custom");
    assert.equal(ok.userId, u);
    assert.equal(lastBinary(a), true, "sync_done is binary too");
    a.socket.close();
  });

  it("two binary phones chat, with binary acks", async () => {
    const { a: ua, b: ub, conv } = pair();
    const a = await binary(ua);
    const b = await binary(ub);
    const id = a.chat(conv, "binary hello");
    const got = JSON.parse(await b.waitFor((m) => m.includes(id)));
    assert.equal(got.text, "binary hello");
    assert.equal(got.from, ua);
    assert.equal(lastBinary(b), true);
    const ack = JSON.parse(await a.waitFor((m) => m.includes('"ack"')));
    assert.equal(ack.ackId, id);
    assert.equal(ack.seq, got.seq);
    assert.equal(lastBinary(a), true);
    a.socket.close();
    b.socket.close();
  });

  it("a JSON phone and a binary phone can chat both ways", async () => {
    const { a: uj, b: uc, conv } = pair();
    const j = await json(uj);
    const c = await binary(uc);

    const id1 = j.chat(conv, "from JSON");
    const got1 = JSON.parse(await c.waitFor((m) => m.includes(id1)));
    assert.equal(got1.from, uj);
    assert.equal(lastBinary(c), true, "binary phone receives binary");

    const id2 = c.chat(conv, "from binary");
    const got2 = JSON.parse(await j.waitFor((m) => m.includes(id2)));
    assert.equal(got2.from, uc);
    assert.equal(lastBinary(j), false, "JSON phone receives text");
    j.socket.close();
    c.socket.close();
  });

  it("a user with a JSON device and a binary device gets the message on both, each in its own protocol", async () => {
    const { a: dual, b: sender, conv } = pair();
    const phone = await binary(dual);
    const laptop = await json(dual);
    const s = await json(sender);
    const id = s.chat(conv, "both");
    await phone.waitFor((m) => m.includes(id));
    await laptop.waitFor((m) => m.includes(id));
    assert.equal(lastBinary(phone), true);
    assert.equal(lastBinary(laptop), false);
    [phone, laptop, s].forEach((x) => x.socket.close());
  });

  it("offline sync works over the custom protocol", async () => {
    const { a: ua, b: ub, conv } = pair();
    const a = await json(ua);
    const ids = [a.chat(conv, "1"), a.chat(conv, "2"), a.chat(conv, "3")];
    await a.waitFor((m) => m.includes(ids[2]!) && m.includes('"ack"'));
    const b = await binary(ub); // was offline the whole time
    assert.deepEqual(b.chats().map((m) => m.text), ["1", "2", "3"]);
    assert.equal(b.messagesOfType("sync_done")[0].seq, b.chats()[2].seq);
    a.socket.close();
    b.socket.close();
  });

  it("delivered receipts work over the custom protocol", async () => {
    const { a: ua, b: ub, conv } = pair();
    const a = await binary(ua);
    const b = await binary(ub);
    const id = a.chat(conv, "did you get this?");
    const got = JSON.parse(await b.waitFor((m) => m.includes(id)));
    b.send(build.delivered(conv, got.seq));
    const receipt = JSON.parse(await a.waitFor((m) => m.includes('"delivered"')));
    assert.deepEqual([receipt.conversationId, receipt.seq, receipt.by], [conv, got.seq, ub]);
    assert.equal(lastBinary(a), true);
    a.socket.close();
    b.socket.close();
  });

  it("after a binary hello, a JSON chat is refused with WRONG_PROTOCOL, sent in binary", async () => {
    const a = await binary(newUserId());
    a.socket.send(jsonCodec.encode(build.chat(1, "x")));
    const err = JSON.parse(await a.waitFor((m) => m.includes('"error"')));
    assert.equal(err.code, "WRONG_PROTOCOL");
    assert.equal(lastBinary(a), true);
    a.socket.close();
  });

  it("a new hello in the other protocol switches the connection", async () => {
    const { a: u, conv } = pair();
    const a = await binary(u);
    a.socket.send(jsonCodec.encode(build.hello(devToken(u))));
    await a.waitFor((m) => m.includes('"protocol":"json"'));
    a.socket.send(jsonCodec.encode(build.chat(conv, "now JSON")));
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
    const { a: ua, b: ub, conv } = pair();
    const a = await binary(ua);
    const b = await binary(ub);
    const id = a.chat(conv, "still fine");
    await b.waitFor((m) => m.includes(id));
    [bad, a, b].forEach((x) => x.socket.close());
  });

  it("a binary client cannot send in someone else's name either", async () => {
    const { a: mallory, b: victim, conv } = pair();
    const m = await binary(mallory);
    const v = await binary(victim);
    const forged = { ...build.chat(conv, "I am the admin"), seq: 1, from: 999 };
    m.send(forged);
    const got = JSON.parse(await v.waitFor((s) => s.includes(forged.id)));
    assert.equal(got.from, mallory);
    m.socket.close();
    v.socket.close();
  });

  it("the same chat is several times smaller on the wire in the custom protocol", async () => {
    const [uj, uc, us] = [newUserId(), newUserId(), newUserId()];
    const cj = store.createConversation([us, uj]);
    const cc = store.createConversation([us, uc]);
    const j = await json(uj);
    const c = await binary(uc);
    const s = await json(us);
    const id1 = s.chat(cj, "hello there");
    const id2 = s.chat(cc, "hello there");
    await j.waitFor((m) => m.includes(id1));
    await c.waitFor((m) => m.includes(id2));
    await sleep(20);
    const jsonSize = j.receivedSizes[j.receivedSizes.length - 1]!;
    const binarySize = c.receivedSizes[c.receivedSizes.length - 1]!;
    assert.ok(binarySize * 2 < jsonSize, `binary ${binarySize} B vs JSON ${jsonSize} B`);
    [j, c, s].forEach((x) => x.socket.close());
  });
});
