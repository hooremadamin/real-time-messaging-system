import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { confirmMessage, deliveryOf, firstSeq, lastSeq, mergeMessages, recordDelivered, withDayHeadings, type UiMessage } from "./thread.ts";

const msg = (over: Partial<UiMessage>): UiMessage => ({ key: "k", conversationId: 1, from: 2, text: "hi", ts: 1000, ...over });

describe("mergeMessages: every message shown once, in server order", () => {
  test("orders by seq, and puts messages still being sent last", () => {
    const out = mergeMessages([], [msg({ key: "c", seq: 3 }), msg({ key: "p", ts: 5 }), msg({ key: "a", seq: 1 })]);
    assert.deepEqual(out.map((m) => m.key), ["a", "c", "p"]);
  });

  test("the same message from history and from the socket is shown once (same seq, different keys)", () => {
    const fromHistory = msg({ key: "db-7", seq: 7, text: "hello" });
    const fromSocket = msg({ key: "00000000-0000-4000-8000-000000000007", seq: 7, text: "hello" });
    const out = mergeMessages([fromHistory], [fromSocket]);
    assert.equal(out.length, 1);
    assert.equal(out[0]!.key, fromSocket.key, "the real id replaces the db- placeholder");
  });

  test("a duplicate delivery of the same message (same key and seq) changes nothing", () => {
    const m = msg({ key: "u1", seq: 4 });
    assert.deepEqual(mergeMessages([m], [m]), [m]);
  });

  test("my message: sending -> stored keeps one bubble and takes the server's seq and time", () => {
    const pending = msg({ key: "mine", from: 1, local: "sending", ts: 2000 });
    const stored = msg({ key: "mine", from: 1, seq: 9, ts: 2100 });
    const out = mergeMessages([pending], [stored]);
    assert.deepEqual(out, [stored]);
  });

  test("an old outbox copy arriving after the stored copy does not turn it back into 'sending'", () => {
    const stored = msg({ key: "mine", from: 1, seq: 9 });
    const out = mergeMessages([stored], [msg({ key: "mine", from: 1, local: "sending" })]);
    assert.equal(out[0]!.seq, 9);
    assert.equal(out[0]!.local, undefined);
  });

  test("same text with different ids are two messages (identity, not content)", () => {
    const out = mergeMessages([], [msg({ key: "a", seq: 1, text: "ok" }), msg({ key: "b", seq: 2, text: "ok" })]);
    assert.equal(out.length, 2);
  });

  test("confirmMessage gives a pending message its seq", () => {
    const out = confirmMessage([msg({ key: "x", from: 1, local: "sending" })], "x", 12);
    assert.equal(out[0]!.seq, 12);
    assert.equal(out[0]!.local, undefined);
  });
});

describe("deliveryOf: Sending, Sent, Delivered", () => {
  const me = 1;
  test("someone else's message has no status", () => {
    assert.equal(deliveryOf(msg({ from: 2, seq: 1 }), me, [1, 2], {}), undefined);
  });
  test("not stored yet: sending, or failed", () => {
    assert.deepEqual(deliveryOf(msg({ from: me, local: "sending" }), me, [1, 2], {}), { state: "sending" });
    assert.deepEqual(deliveryOf(msg({ from: me, local: "failed" }), me, [1, 2], {}), { state: "failed" });
  });
  test("stored but not on their phone yet: sent", () => {
    assert.deepEqual(deliveryOf(msg({ from: me, seq: 5 }), me, [1, 2], { 2: 4 }), { state: "sent" });
  });
  test("their phone confirmed up to this seq or later: delivered", () => {
    assert.deepEqual(deliveryOf(msg({ from: me, seq: 5 }), me, [1, 2], { 2: 5 }), { state: "delivered" });
    assert.deepEqual(deliveryOf(msg({ from: me, seq: 5 }), me, [1, 2], { 2: 40 }), { state: "delivered" });
  });
  test("group: delivered to some members only", () => {
    assert.deepEqual(deliveryOf(msg({ from: me, seq: 5 }), me, [1, 2, 3, 4], { 2: 9, 3: 5 }), { state: "partly", done: 2, total: 3 });
    assert.deepEqual(deliveryOf(msg({ from: me, seq: 5 }), me, [1, 2, 3, 4], { 2: 9, 3: 5, 4: 6 }), { state: "delivered" });
  });
  test("recordDelivered only moves forward", () => {
    const marks = recordDelivered({ 2: 8 }, 2, 5);
    assert.deepEqual(marks, { 2: 8 });
    assert.deepEqual(recordDelivered(marks, 2, 10), { 2: 10 });
  });
});

describe("helpers", () => {
  test("first and last stored seq ignore messages still being sent", () => {
    const list = [msg({ key: "a", seq: 3 }), msg({ key: "b", seq: 8 }), msg({ key: "c", local: "sending" })];
    assert.equal(lastSeq(list), 8);
    assert.equal(firstSeq(list), 3);
    assert.equal(lastSeq([]), 0);
    assert.equal(firstSeq([]), undefined);
  });

  test("a day heading wherever the day changes; first message of each sender's run marked", () => {
    const day1 = new Date(2026, 11, 14, 10).getTime();
    const day2 = new Date(2026, 11, 15, 9).getTime();
    const items = withDayHeadings([
      msg({ key: "a", seq: 1, ts: day1, from: 2 }),
      msg({ key: "b", seq: 2, ts: day1 + 1000, from: 2 }),
      msg({ key: "c", seq: 3, ts: day2, from: 2 }),
      msg({ key: "d", seq: 4, ts: day2 + 1, from: 1 }),
    ]);
    assert.deepEqual(
      items.map((i) => (i.kind === "day" ? "day" : `${i.key}${i.firstOfRun ? "*" : ""}`)),
      ["day", "a*", "b", "day", "c*", "d*"],
    );
  });
});
