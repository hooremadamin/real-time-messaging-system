import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DeliveryStats } from "../src/monitoring/deliveryStats.js";
import { build } from "../src/protocols/message.js";
import { newUserId, startTestServer, TestClient, waitUntil } from "./helpers.js";

describe("DeliveryStats", () => {
  it("counts a private message as waiting until the recipient confirms it", () => {
    const s = new DeliveryStats();
    s.recordStored(1, 10, [2]);
    assert.deepEqual(s.snapshot(), { chatMessagesStored: 1, duplicatesIgnored: 0, waitingForDelivery: 1, waitingReceipts: 1 });
    s.recordDelivered(1, 10, 2);
    assert.equal(s.snapshot().waitingForDelivery, 0);
    assert.equal(s.snapshot().chatMessagesStored, 1);
  });

  it("airplane mode: three missed messages wait, one receipt for the last clears all three", () => {
    const s = new DeliveryStats();
    for (const seq of [5, 6, 7]) s.recordStored(1, seq, [2]);
    assert.equal(s.snapshot().waitingForDelivery, 3);
    s.recordDelivered(1, 7, 2);
    assert.equal(s.snapshot().waitingForDelivery, 0);
  });

  it("a group message waits until every other member has confirmed it", () => {
    const s = new DeliveryStats();
    s.recordStored(3, 20, [2, 3, 4]);
    s.recordDelivered(3, 20, 2);
    assert.deepEqual([s.snapshot().waitingForDelivery, s.snapshot().waitingReceipts], [1, 2]);
    s.recordDelivered(3, 20, 3);
    s.recordDelivered(3, 20, 4);
    assert.deepEqual([s.snapshot().waitingForDelivery, s.snapshot().waitingReceipts], [0, 0]);
  });

  it("a receipt only clears messages up to its seq, in its own conversation", () => {
    const s = new DeliveryStats();
    s.recordStored(1, 5, [2]);
    s.recordStored(1, 9, [2]);
    s.recordStored(4, 6, [2]);
    s.recordDelivered(1, 5, 2);
    assert.equal(s.snapshot().waitingForDelivery, 2); // seq 9 and the other conversation
  });

  it("counts duplicates, and a message with no recipients never waits", () => {
    const s = new DeliveryStats();
    s.recordDuplicate();
    s.recordDuplicate();
    s.recordStored(1, 1, []);
    assert.deepEqual(s.snapshot(), { chatMessagesStored: 1, duplicatesIgnored: 2, waitingForDelivery: 0, waitingReceipts: 0 });
  });
});

describe("DeliveryStats through the real protocol handler", () => {
  it("counts the stored message once, the two re-sends as duplicates, and clears it on the receipt", async () => {
    const stats = new DeliveryStats();
    const { server, store } = await startTestServer({}, { stats });
    const [ua, ub] = [newUserId(), newUserId()];
    const conv = store.createConversation([ua, ub]);
    const a = await TestClient.login(server.port, ua);
    const message = build.chat(conv, "counted once");
    for (let i = 0; i < 3; i++) a.send(message);
    await waitUntil(() => a.messagesOfType("ack").length === 3);
    assert.deepEqual(stats.snapshot(), { chatMessagesStored: 1, duplicatesIgnored: 2, waitingForDelivery: 1, waitingReceipts: 1 });

    // The recipient comes online, gets it in the sync, and confirms it.
    const b = await TestClient.login(server.port, ub);
    const seq = b.chats()[0].seq;
    b.send(build.delivered(conv, seq));
    await waitUntil(() => stats.snapshot().waitingForDelivery === 0);
    a.socket.close();
    b.socket.close();
    await server.stop();
  });
});
