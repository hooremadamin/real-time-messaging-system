import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ChatClient, type ChatClientEvents, type KeyValueStore, type WebSocketLike } from "../../protocol/src/client.js";
import { customCodec } from "../../protocol/src/customCodec.js";
import { jsonCodec } from "../../protocol/src/jsonCodec.js";
import type { ProtocolName } from "../../protocol/src/message.js";
import type { RunningServer } from "../src/app.js";
import { devToken } from "../src/storage/devAuthenticator.js";
import type { MemoryStore } from "../src/storage/memoryStore.js";
import { newUserId, startTestServer } from "./helpers.js";

/**
 * The phone-side module (protocol/src/client.ts) against the real server.
 * It runs on Node's built-in WebSocket, which behaves like a browser's.
 * A FakeNetwork sits in between to simulate airplane mode and lost acks.
 */

/** One phone's network. Cuts affect the sockets open now; sockets opened later work again. */
class FakeNetwork {
  private readonly sockets: FakeSocket[] = [];
  /** Drop every ack the server sends, on all sockets (old and new). */
  dropAcks = false;
  /** Whether each frame this phone sent was binary. */
  readonly sentBinary: boolean[] = [];
  socketsOpened = 0;

  create = (url: string): WebSocketLike => {
    const socket = new FakeSocket(url, this);
    this.sockets.push(socket);
    this.socketsOpened++;
    return socket;
  };

  /** Airplane mode: nothing gets through on the sockets open now, and the phone is not told. */
  goOffline() {
    for (const s of this.sockets) s.cut = true;
  }

  /** Lose the next ack only, on the socket open now. */
  dropNextAck() {
    const current = this.sockets.at(-1)!;
    current.dropOneAck = true;
  }

  closeAll() {
    for (const s of this.sockets) s.real.close();
  }
}

class FakeSocket implements WebSocketLike {
  readonly real: WebSocket;
  cut = false;
  dropOneAck = false;

  constructor(
    url: string,
    private readonly net: FakeNetwork,
  ) {
    this.real = new WebSocket(url);
  }
  get binaryType() {
    return this.real.binaryType;
  }
  set binaryType(type: string) {
    this.real.binaryType = type as BinaryType;
  }
  send(data: string | Uint8Array) {
    this.net.sentBinary.push(typeof data !== "string");
    if (!this.cut) this.real.send(data as string | Uint8Array<ArrayBuffer>);
  }
  close() {
    this.real.close();
  }
  addEventListener(type: "open" | "close" | "error" | "message", listener: (event: any) => void) {
    this.real.addEventListener(type, (event: any) => {
      if (this.cut) return; // a dead network: no frames, and no close event either
      if (type === "message" && this.isAck(event.data)) {
        if (this.net.dropAcks) return;
        if (this.dropOneAck) return void (this.dropOneAck = false);
      }
      listener(event);
    });
  }
  private isAck(data: unknown): boolean {
    try {
      const m = typeof data === "string" ? jsonCodec.decode(data) : customCodec.decode(new Uint8Array(data as ArrayBuffer));
      return m.type === "ack";
    } catch {
      return false;
    }
  }
}

function memoryStorage(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

/** Everything a client reported, in order. */
function record(client: ChatClient) {
  const log = {
    messages: [] as ChatClientEvents["message"][],
    sent: [] as ChatClientEvents["sent"][],
    failed: [] as ChatClientEvents["failed"][],
    delivered: [] as ChatClientEvents["delivered"][],
    errors: [] as ChatClientEvents["error"][],
    statuses: [] as ChatClientEvents["status"][],
    synced: 0,
  };
  client.on("message", (e) => log.messages.push(e));
  client.on("sent", (e) => log.sent.push(e));
  client.on("failed", (e) => log.failed.push(e));
  client.on("delivered", (e) => log.delivered.push(e));
  client.on("error", (e) => log.errors.push(e));
  client.on("status", (e) => log.statuses.push(e));
  client.on("synced", () => log.synced++);
  return log;
}

async function until(condition: () => boolean, what: string, timeoutMs = 4000) {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

for (const protocol of ["json", "custom"] as ProtocolName[]) {
  describe(`phone client module (${protocol} protocol)`, () => {
    let server: RunningServer;
    let store: MemoryStore;
    const cleanups: (() => void)[] = [];

    before(async () => {
      ({ server, store } = await startTestServer());
    });
    after(async () => {
      for (const c of cleanups) c();
      await server.stop();
    });

    /** A logged-in phone, with its own fake network and storage. */
    async function phone(userId: number, opts: { storage?: KeyValueStore; ackTimeoutMs?: number; maxAttempts?: number; connect?: boolean } = {}) {
      const net = new FakeNetwork();
      const storage = opts.storage ?? memoryStorage();
      const client = new ChatClient({
        url: `ws://127.0.0.1:${server.port}`,
        token: devToken(userId),
        protocol,
        storage,
        createSocket: net.create,
        ackTimeoutMs: opts.ackTimeoutMs ?? 300,
        maxAttempts: opts.maxAttempts,
        reconnectDelaysMs: [20, 50],
      });
      const log = record(client);
      cleanups.push(() => {
        client.close();
        net.closeAll();
      });
      if (opts.connect !== false) {
        client.connect();
        await until(() => log.synced > 0, "first sync");
      }
      return { client, log, net, storage };
    }

    function pair() {
      const a = newUserId();
      const b = newUserId();
      return { a, b, conv: store.createConversation([a, b]) };
    }

    const texts = (log: ReturnType<typeof record>) => log.messages.map((m) => m.text);

    test("chat in order, sent and delivered receipts, in the chosen protocol", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a);
      const B = await phone(b);
      const ids = Array.from({ length: 10 }, (_, i) => A.client.send(conv, String(i + 1)));

      await until(() => B.log.messages.length === 10, "B gets 10");
      assert.deepEqual(texts(B.log), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
      assert.deepEqual(B.log.messages.map((m) => m.id), ids);
      assert.ok(B.log.messages.every((m) => m.from === a && !m.fromSync));

      await until(() => A.log.sent.length === 10, "A gets 10 acks");
      assert.deepEqual(A.log.sent.map((s) => s.id), ids);
      assert.deepEqual(A.log.sent.map((s) => s.seq), B.log.messages.map((m) => m.seq));
      assert.equal(A.client.pending().length, 0);

      const last = B.log.messages.at(-1)!.seq;
      await until(() => A.log.delivered.some((d) => d.seq === last && d.by === b), "A sees delivered by B");
      // Every frame went out in the chosen protocol.
      assert.ok(A.net.sentBinary.every((binary) => binary === (protocol === "custom")));
    });

    test("airplane mode on the receiver: the missed messages come back on reconnect, no gaps, no repeats", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a);
      const B = await phone(b);
      for (const t of ["1", "2", "3"]) A.client.send(conv, t);
      await until(() => B.log.messages.length === 3, "B gets 1-3");

      B.net.goOffline();
      for (const t of ["4", "5", "6"]) A.client.send(conv, t);
      await until(() => A.log.sent.length === 6, "server stores 4-6");
      await pause(100);
      assert.equal(B.log.messages.length, 3, "4-6 were lost on the dead connection");

      B.client.reconnectNow(); // what the app does on the browser's "online" event
      await until(() => B.log.messages.length === 6, "B catches up");
      await pause(100);
      assert.deepEqual(texts(B.log), ["1", "2", "3", "4", "5", "6"]);
      assert.deepEqual(B.log.messages.slice(3).map((m) => m.fromSync), [true, true, true]);
    });

    test("airplane mode on the sender: no ack in time, so it reconnects and re-sends with the same id", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 150 });
      const B = await phone(b);

      A.net.goOffline();
      const id = A.client.send(conv, "sent while offline");
      await until(() => A.log.sent.length === 1, "A's message is acked after reconnecting");
      assert.equal(A.log.sent[0]!.id, id);
      await until(() => B.log.messages.length === 1, "B gets it");
      await pause(100);
      assert.deepEqual(B.log.messages.map((m) => m.id), [id]);
      assert.ok(A.net.socketsOpened >= 2, "A opened a new connection");
    });

    test("a lost ack: the re-sent message is acked again but stored and delivered only once", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 150 });
      const B = await phone(b);

      A.net.dropNextAck();
      const id = A.client.send(conv, "only once");
      await until(() => B.log.messages.length === 1, "B gets it");
      await until(() => A.log.sent.length === 1, "A's retry is acked");
      await pause(200);
      assert.equal(B.log.messages.length, 1, "B did not get a duplicate");
      assert.equal(A.log.sent[0]!.id, id);
      assert.equal(A.log.sent[0]!.seq, B.log.messages[0]!.seq, "the retry was acked with the original seq");
    });

    test("never lost silently: after maxAttempts with no ack it is reported failed, and retry() sends it", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 100, maxAttempts: 3 });
      const B = await phone(b);

      A.net.dropAcks = true;
      const id = A.client.send(conv, "stubborn");
      await until(() => A.log.failed.length === 1, "reported failed");
      assert.equal(A.log.failed[0]!.id, id);
      assert.deepEqual(A.client.pending().map((m) => [m.id, m.status, m.attempts]), [[id, "failed", 3]]);
      assert.equal(B.log.messages.length, 1, "3 sends, still stored and delivered once");

      A.net.dropAcks = false;
      A.client.retry(id);
      await until(() => A.log.sent.length === 1, "retry acked");
      assert.equal(A.client.pending().length, 0);
      await pause(100);
      assert.equal(B.log.messages.length, 1);
    });

    test("a message to a conversation the user is not in fails at once with NOT_MEMBER", async () => {
      const { a } = pair();
      const other = store.createConversation([newUserId(), newUserId()]);
      const A = await phone(a);
      const id = A.client.send(other, "let me in");
      await until(() => A.log.failed.length === 1, "failed");
      assert.deepEqual(A.log.failed[0], { id, code: "NOT_MEMBER", reason: A.log.failed[0]!.reason });
      assert.equal(A.client.pending()[0]!.attempts, 1, "not re-sent: it cannot succeed");
    });

    test("survives the app being closed: queued messages are sent and nothing is downloaded twice", async () => {
      const { a, b, conv } = pair();
      const storage = memoryStorage();
      const A1 = await phone(a, { storage });
      const B = await phone(b);
      B.client.send(conv, "before");
      await until(() => A1.log.messages.length === 1, "A gets 'before'");

      A1.client.close();
      const queuedId = A1.client.send(conv, "typed while the app was closed");
      B.client.send(conv, "while A was away");
      await until(() => B.log.sent.length === 2, "B's messages stored");

      // The app is opened again: a new client on the same saved storage.
      const A2 = await phone(a, { storage, connect: false });
      A2.client.connect();
      await until(() => A2.log.synced > 0 && A2.log.sent.length === 1, "A2 synced and sent the queued message");
      assert.deepEqual(texts(A2.log), ["while A was away"], "only the missed message, not 'before' again");
      assert.equal(A2.log.sent[0]!.id, queuedId);
      await until(() => B.log.messages.some((m) => m.id === queuedId), "B gets the queued message");
    });

    test("a bad login token is reported once and does not cause a reconnect loop", async () => {
      const net = new FakeNetwork();
      const client = new ChatClient({
        url: `ws://127.0.0.1:${server.port}`,
        token: "not-a-token",
        protocol,
        storage: memoryStorage(),
        createSocket: net.create,
        reconnectDelaysMs: [20],
      });
      const log = record(client);
      cleanups.push(() => {
        client.close();
        net.closeAll();
      });
      client.connect();
      await until(() => log.errors.length === 1, "error reported");
      await pause(200);
      assert.equal(log.errors[0]!.code, "UNAUTHORIZED");
      assert.equal(net.socketsOpened, 1);
      assert.equal(log.statuses.at(-1), "offline");
    });
  });
}
