import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { ChatClient, type ChatClientEvents, type KeyValueStore, type WebSocketLike } from "../../protocol/src/client.js";
import { customCodec } from "../../protocol/src/customCodec.js";
import { jsonCodec } from "../../protocol/src/jsonCodec.js";
import { newMessageId, type ProtocolMessage, type ProtocolName } from "../../protocol/src/message.js";
import type { RunningServer } from "../src/app.js";
import { devToken } from "../src/storage/devAuthenticator.js";
import { MemoryStore } from "../src/storage/memoryStore.js";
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
  /** Swallow every chat message this phone sends, on all sockets: the server never gets it. */
  dropChatsOut = false;
  /** Whether each frame this phone sent was binary. */
  readonly sentBinary: boolean[] = [];
  /** Every message this phone sent, decoded, in order. */
  readonly sent: ProtocolMessage[] = [];
  /** Message types this phone sent ("out") and was handed ("in"), in the one order they happened. */
  readonly wire: { dir: "in" | "out"; type: string }[] = [];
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

  /** Sockets the server still has open (not closed or closing). */
  openSockets(): number {
    return this.sockets.filter((s) => s.real.readyState === WebSocket.OPEN).length;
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
    const message = decodeAny(data);
    if (message) this.net.sent.push(message);
    if (message) this.net.wire.push({ dir: "out", type: message.type });
    if (this.net.dropChatsOut && message?.type === "chat") return;
    if (!this.cut) this.real.send(data as string | Uint8Array<ArrayBuffer>);
  }
  close() {
    this.real.close();
  }
  addEventListener(type: "open" | "close" | "error" | "message", listener: (event: any) => void) {
    this.real.addEventListener(type, (event: any) => {
      if (this.cut) return; // a dead network: no frames, and no close event either
      const incoming = type === "message" ? decodeAny(event.data) : undefined;
      if (incoming?.type === "ack") {
        if (this.net.dropAcks) return;
        if (this.dropOneAck) return void (this.dropOneAck = false);
      }
      if (incoming) this.net.wire.push({ dir: "in", type: incoming.type });
      listener(event);
    });
  }
}

/** Decodes a frame in the protocol its kind says; undefined if it is not a protocol message. */
function decodeAny(data: unknown): ProtocolMessage | undefined {
  try {
    if (typeof data === "string") return jsonCodec.decode(data);
    return customCodec.decode(data instanceof Uint8Array ? data : new Uint8Array(data as ArrayBuffer));
  } catch {
    return undefined;
  }
}

/** A MemoryStore a test can make fail, or pause, during an offline sync. */
class ControlledStore extends MemoryStore {
  /** The next missedSince call throws, as a database error would. */
  failNextSync = false;
  /** While set, the next sync that sends something waits for this before it ends (before sync_done). */
  holdSyncEnd?: Promise<void>;

  override async missedSince(userId: number, since: number, limit: number) {
    if (this.failNextSync) {
      this.failNextSync = false;
      throw new Error("database unavailable (test)");
    }
    const result = await super.missedSince(userId, since, limit);
    const hold = this.holdSyncEnd;
    if (!hold) return result;
    if (result.messages.length > 0) return { ...result, hasMore: true }; // so the server asks again, and that call waits
    this.holdSyncEnd = undefined;
    await hold;
    return result;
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
    ready: [] as ChatClientEvents["ready"][],
    rtt: [] as ChatClientEvents["rtt"][],
    /** "message", "sent" and "synced" events in the order they happened. */
    order: [] as string[],
    synced: 0,
  };
  client.on("message", (e) => log.messages.push(e));
  client.on("sent", (e) => log.sent.push(e));
  client.on("failed", (e) => log.failed.push(e));
  client.on("delivered", (e) => log.delivered.push(e));
  client.on("error", (e) => log.errors.push(e));
  client.on("status", (e) => log.statuses.push(e));
  client.on("synced", () => log.synced++);
  client.on("ready", (e) => log.ready.push(e));
  client.on("rtt", (e) => log.rtt.push(e));
  for (const type of ["message", "sent", "synced"] as const) client.on(type, () => log.order.push(type));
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

/** The TA's special-character test string, plus a real multi-line string and emoji. */
const SPECIAL_TEXT =
  'Hello, I\'m good! | Test: "quoted", {braces}, [brackets], \\backslash\\, newline\\n, tab\\t, and Arabic مرحبا' +
  "\nsecond line\r\n\tindented third line\n" +
  "emoji: 😀👍🏽👨‍👩‍👧 ✓ \u0000 end";

for (const protocol of ["json", "custom"] as ProtocolName[]) {
  const other: ProtocolName = protocol === "json" ? "custom" : "json";

  describe(`phone client module (${protocol} protocol)`, () => {
    let server: RunningServer;
    let store: MemoryStore;
    const cleanups: (() => void)[] = [];
    const extraServers: RunningServer[] = [];

    before(async () => {
      ({ server, store } = await startTestServer());
    });
    after(async () => {
      for (const c of cleanups) c();
      await server.stop();
      for (const s of extraServers) await s.stop();
    });

    interface PhoneOptions {
      storage?: KeyValueStore;
      ackTimeoutMs?: number;
      maxAttempts?: number;
      keepaliveIntervalMs?: number;
      connect?: boolean;
      /** Another server than the shared one. */
      port?: number;
    }

    /** A logged-in phone, with its own fake network and storage. */
    async function phone(userId: number, opts: PhoneOptions = {}) {
      const net = new FakeNetwork();
      const storage = opts.storage ?? memoryStorage();
      const client = new ChatClient({
        url: `ws://127.0.0.1:${opts.port ?? server.port}`,
        token: devToken(userId),
        protocol,
        storage,
        createSocket: net.create,
        ackTimeoutMs: opts.ackTimeoutMs ?? 300,
        maxAttempts: opts.maxAttempts,
        reconnectDelaysMs: [20, 50],
        keepaliveIntervalMs: opts.keepaliveIntervalMs,
        autoNetworkEvents: false,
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

    /** A separate, fresh server (e.g. to simulate a reset, or to use the dev seed data). */
    async function freshServer<S extends MemoryStore = MemoryStore>(customStore?: S) {
      const started = await startTestServer({}, customStore ? { store: customStore } : {});
      extraServers.push(started.server);
      return { server: started.server, store: (customStore ?? started.store) as S };
    }

    function pair() {
      const a = newUserId();
      const b = newUserId();
      return { a, b, conv: store.createConversation([a, b]) };
    }

    const texts = (log: ReturnType<typeof record>) => log.messages.map((m) => m.text);
    const sentOfType = (net: FakeNetwork, type: string) => net.sent.filter((m) => m.type === type);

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
      assert.equal(A.client.protocol, protocol);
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

    test("a lost ack: the sender reports it sent exactly once, never as an incoming message, and sends no receipt for it", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 150 });
      const B = await phone(b);

      A.net.dropNextAck();
      const id = A.client.send(conv, "only once");
      await until(() => B.log.messages.length === 1, "B gets it");
      await until(() => A.log.sent.length === 1, "A learns it is stored");
      await pause(300);
      assert.equal(B.log.messages.length, 1, "B did not get a duplicate");
      assert.deepEqual(A.log.sent, [{ id, seq: B.log.messages[0]!.seq }], "exactly one 'sent', with the original seq");
      assert.equal(A.log.messages.length, 0, "its own message is not shown as a new incoming message");
      assert.equal(sentOfType(A.net, "delivered").length, 0, "no receipt for its own message");
      assert.equal(A.client.pending().length, 0);
    });

    test("every ack lost: the message coming back in the sync confirms it, so it is not reported failed", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 100, maxAttempts: 3 });
      const B = await phone(b);

      A.net.dropAcks = true;
      const id = A.client.send(conv, "acks all lost");
      await until(() => A.log.sent.length === 1, "confirmed by the sync");
      await pause(300);
      assert.deepEqual(A.log.sent.map((s) => s.id), [id]);
      assert.equal(A.log.failed.length, 0);
      assert.equal(A.log.messages.length, 0);
      assert.equal(B.log.messages.length, 1);
    });

    test("never lost silently: after maxAttempts with no ack it is reported failed, and retry() sends it", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 100, maxAttempts: 3 });
      const B = await phone(b);

      A.net.dropChatsOut = true; // the server never receives it
      const id = A.client.send(conv, "stubborn");
      await until(() => A.log.failed.length === 1, "reported failed");
      assert.equal(A.log.failed[0]!.id, id);
      assert.deepEqual(A.client.pending().map((m) => [m.id, m.status, m.attempts]), [[id, "failed", 3]]);
      assert.equal(sentOfType(A.net, "chat").length, 3, "sent 3 times, always with the same id");
      assert.ok(sentOfType(A.net, "chat").every((m) => m.id === id));
      assert.equal(B.log.messages.length, 0);

      A.net.dropChatsOut = false;
      A.client.retry(id);
      await until(() => A.log.sent.length === 1, "retry acked");
      assert.equal(A.client.pending().length, 0);
      await until(() => B.log.messages.length === 1, "B gets it");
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

    test("the outbox is sent only after sync_done: the missed history comes first, then the queued messages, in order", async () => {
      const { a, b, conv } = pair();
      const storage = memoryStorage();
      const A1 = await phone(a, { storage });
      const B = await phone(b);
      A1.client.close();

      const queued = ["queued 1", "queued 2", "queued 3"].map((t) => A1.client.send(conv, t));
      for (const t of ["missed 1", "missed 2"]) B.client.send(conv, t);
      await until(() => B.log.sent.length === 2, "B's messages stored");

      const A2 = await phone(a, { storage, connect: false });
      A2.client.connect();
      await until(() => A2.log.sent.length === 3, "queued messages acked");
      assert.deepEqual(texts(A2.log), ["missed 1", "missed 2"]);
      assert.deepEqual(A2.log.order, ["message", "message", "synced", "sent", "sent", "sent"]);
      // The server handles frames one at a time, so the replies above would come in this
      // order even if the phone sent too early. Check when the phone SENT instead.
      const syncDoneAt = A2.net.wire.findIndex((w) => w.dir === "in" && w.type === "sync_done");
      const firstChatAt = A2.net.wire.findIndex((w) => w.dir === "out" && w.type === "chat");
      assert.ok(syncDoneAt >= 0 && firstChatAt > syncDoneAt, "no chat sent before sync_done arrived");
      assert.deepEqual(A2.log.sent.map((s) => s.id), queued);
      // Each queued message was stored after the history it was typed after.
      const lastMissed = B.log.sent.at(-1)!.seq;
      assert.ok(A2.log.sent.every((s) => s.seq > lastMissed));

      await until(() => B.log.messages.length === 3, "B gets the queued messages");
      assert.deepEqual(texts(B.log), ["queued 1", "queued 2", "queued 3"]);
      assert.deepEqual(B.log.messages.map((m) => m.id), queued);
    });

    test("storage that throws (Safari private mode) never breaks the client", async () => {
      const { a, b, conv } = pair();
      const broken: KeyValueStore = {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      };
      const A = await phone(a, { storage: broken });
      const B = await phone(b);
      const id = A.client.send(conv, "still works");
      await until(() => A.log.sent.length === 1 && B.log.messages.length === 1, "sent and received");
      assert.equal(A.log.sent[0]!.id, id);
      B.client.send(conv, "back");
      await until(() => A.log.messages.length === 1, "A receives");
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
        autoNetworkEvents: false,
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

    test("connect() called twice (React StrictMode) leaves exactly one live connection", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { connect: false });
      const B = await phone(b);
      A.client.connect();
      A.client.connect();
      await until(() => A.log.synced > 0, "A synced");
      await pause(200);
      assert.equal(A.net.socketsOpened, 2);
      assert.equal(A.net.openSockets(), 1, "the first socket was closed");
      const onServer = server.manager.list().filter((c) => c.userId === String(a));
      assert.equal(onServer.length, 1, "the server has one connection for A");
      assert.equal(A.log.ready.length, 1);

      B.client.send(conv, "once");
      await until(() => A.log.messages.length === 1, "A gets it");
      await pause(100);
      assert.equal(A.log.messages.length, 1);
    });

    test(`setProtocol switches mid-session (${protocol} -> ${other} -> ${protocol}) and keeps sending, receiving and syncing`, async () => {
      const { a, b, conv } = pair();
      const A = await phone(a);
      const B = await phone(b);
      A.client.send(conv, "1");
      await until(() => B.log.messages.length === 1, "B gets 1");

      A.client.setProtocol(protocol); // unchanged: nothing happens
      assert.equal(A.net.socketsOpened, 1);

      A.client.setProtocol(other);
      assert.equal(A.client.protocol, other);
      B.client.send(conv, "2"); // arrives during the switch: live or in the sync
      A.client.send(conv, "3"); // queued until the new sync is done
      await until(() => A.log.ready.length === 2 && A.log.messages.length === 1 && B.log.messages.length === 2, "after the first switch");
      assert.equal(A.log.ready[1]!.protocol, other);
      assert.equal(A.net.sentBinary.at(-1), other === "custom", "now sends in the other protocol");

      A.client.setProtocol(protocol);
      B.client.send(conv, "4");
      A.client.send(conv, "5");
      await until(() => A.log.ready.length === 3 && A.log.messages.length === 2 && B.log.messages.length === 3, "after switching back");
      assert.equal(A.log.ready[2]!.protocol, protocol);
      await until(() => A.log.sent.length === 3, "all of A's messages acked");
      await pause(100);
      assert.deepEqual(texts(A.log), ["2", "4"]);
      assert.deepEqual(texts(B.log), ["1", "3", "5"]);
      assert.equal(A.log.errors.length, 0);
      assert.equal(A.net.socketsOpened, 3);
    });

    test("keepalive: a receiver whose connection silently dies reconnects by itself and gets what it missed", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a);
      const B = await phone(b, { keepaliveIntervalMs: 100, ackTimeoutMs: 200 });
      A.client.send(conv, "1");
      await until(() => B.log.messages.length === 1, "B gets 1");

      B.net.goOffline(); // frozen: swallows frames both ways, no close event
      for (const t of ["2", "3", "4"]) A.client.send(conv, t);
      // No reconnectNow() here: only the keepalive can notice.
      await until(() => B.log.messages.length === 4, "B catches up on its own");
      assert.deepEqual(texts(B.log), ["1", "2", "3", "4"]);
      assert.deepEqual(B.log.messages.slice(1).map((m) => m.fromSync), [true, true, true]);
      assert.ok(B.net.socketsOpened >= 2);
      assert.ok(sentOfType(B.net, "ping").length >= 1, "it pinged before giving up");
    });

    test("keepalive: an idle healthy connection is pinged, answered (rtt) and kept", async () => {
      const { a } = pair();
      const A = await phone(a, { keepaliveIntervalMs: 50, ackTimeoutMs: 300 });
      await until(() => A.log.rtt.length >= 3, "three pongs");
      assert.ok(A.log.rtt.every((r) => r.ms >= 0 && r.ms < 300));
      assert.equal(A.net.socketsOpened, 1, "no needless reconnect");
    });

    test("server reset: a phone whose saved since is ahead of the new log starts again from 0 and gets everything, without looping", async () => {
      const fresh = await freshServer();
      const x = newUserId();
      const y = newUserId();
      const conv = fresh.store.createConversation([x, y]);
      const Y = await phone(y, { port: fresh.server.port });
      for (const t of ["new 1", "new 2", "new 3"]) Y.client.send(conv, t);
      await until(() => Y.log.sent.length === 3, "stored on the fresh server");

      const storage = memoryStorage();
      storage.setItem("chat:since", "50"); // from before the reset
      const X = await phone(x, { port: fresh.server.port, storage, connect: false });
      X.client.connect();
      await until(() => X.log.messages.length === 3, "X gets the whole new log");
      await pause(300);
      assert.deepEqual(texts(X.log), ["new 1", "new 2", "new 3"]);
      assert.equal(X.net.socketsOpened, 2, "one reconnect with since = 0, then no more");
      assert.deepEqual(sentOfType(X.net, "hello").map((h) => (h as { since: number }).since), [50, 0]);
      assert.equal(X.log.synced, 1, "'synced' only after the real sync");
      assert.equal(storage.getItem("chat:since"), String(Y.log.sent.at(-1)!.seq));
    });

    test("server reset to a log that already has more than the phone's since (in its own and in other conversations): the new logId makes it start again from 0", async () => {
      // X knows the shared server's log, and has seen up to seq 4 there.
      const storage = memoryStorage();
      const X1 = await phone(newUserId(), { storage });
      X1.client.close();
      const x = X1.log.ready[0]!.userId;
      storage.setItem("chat:since", "4");

      // The server is replaced. Its new log: one message to X (seq 1, below X's since),
      // five in a conversation X is not in (seq 2-6), then another to X (seq 7).
      const fresh = await freshServer();
      const [y, c, d] = [newUserId(), newUserId(), newUserId()];
      const conv = fresh.store.createConversation([x, y]);
      const others = fresh.store.createConversation([c, d]);
      const save = (from: number, conversationId: number, text: string) =>
        fresh.store.save({ senderId: from, conversationId, id: newMessageId(), text });
      await save(y, conv, "x 1");
      for (let i = 1; i <= 5; i++) await save(c, others, `other ${i}`);
      await save(y, conv, "x 2");

      const X = await phone(x, { port: fresh.server.port, storage, connect: false });
      X.client.connect();
      await until(() => X.log.messages.length === 2, "X gets both of its messages from the new log");
      await pause(300);
      assert.deepEqual(texts(X.log), ["x 1", "x 2"]);
      assert.deepEqual(sentOfType(X.net, "hello").map((h) => (h as { since: number }).since), [4, 0]);
      assert.equal(X.net.socketsOpened, 2, "one reconnect with since = 0, then no more");
      assert.equal(X.log.synced, 1);
      assert.equal(storage.getItem("chat:since"), "7");
    });

    test("the offline sync fails on the server after hello_ok (database error): the phone reconnects, syncs and sends its outbox", async () => {
      const controlled = new ControlledStore();
      const fresh = await freshServer(controlled);
      const [x, y] = [newUserId(), newUserId()];
      const conv = controlled.createConversation([x, y]);
      const X = await phone(x, { port: fresh.server.port, connect: false });
      const id = X.client.send(conv, "queued");
      controlled.failNextSync = true;
      X.client.connect();
      await until(() => X.log.sent.some((s) => s.id === id), "the queued message is stored after the retry");
      assert.ok(X.log.errors.some((e) => e.code === "INTERNAL"), "the failure is reported");
      assert.equal(X.net.socketsOpened, 2);
      assert.equal(X.log.synced, 1);
    });

    test("receipts of a sync that was cut off before sync_done are sent after the next sync", async () => {
      const controlled = new ControlledStore();
      const fresh = await freshServer(controlled);
      const [x, y] = [newUserId(), newUserId()];
      const conv = controlled.createConversation([x, y]);
      for (const text of ["m1", "m2", "m3"]) await controlled.save({ senderId: y, conversationId: conv, id: newMessageId(), text });

      let release!: () => void;
      controlled.holdSyncEnd = new Promise<void>((r) => (release = r));
      const X = await phone(x, { port: fresh.server.port, connect: false });
      X.client.connect();
      await until(() => X.log.messages.length === 3, "the sync's messages arrive");
      assert.equal(X.log.synced, 0, "sync_done has not come yet");
      X.net.goOffline(); // the link dies before sync_done
      X.client.reconnectNow(); // e.g. the keepalive noticed
      release();

      await until(() => X.log.synced === 1, "the next sync finishes");
      await until(() => controlled.deliveredSeq(x, conv) === 3, "the receipt reaches the server");
      assert.deepEqual(texts(X.log), ["m1", "m2", "m3"], "nothing shown twice");
      assert.deepEqual(sentOfType(X.net, "hello").map((h) => (h as { since: number }).since), [0, 3]);
    });

    test("the TA's special characters, a multi-line text and emoji arrive byte-exact (live and in a sync)", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a);
      const B = await phone(b);
      const lines = "line one\nline two\n\nline four";
      A.client.send(conv, SPECIAL_TEXT);
      A.client.send(conv, lines);
      await until(() => B.log.messages.length === 2, "B gets both");
      assert.deepEqual(texts(B.log), [SPECIAL_TEXT, lines]);
      assert.equal(new TextEncoder().encode(B.log.messages[0]!.text).join(), new TextEncoder().encode(SPECIAL_TEXT).join());

      // A second device of B with nothing saved gets them from the sync.
      const B2 = await phone(b);
      assert.deepEqual(texts(B2.log), [SPECIAL_TEXT, lines]);
      assert.ok(B2.log.messages.every((m) => m.fromSync));
    });

    test("a burst of 200 messages from one client arrives at the other exactly once and in order", async () => {
      const { a, b, conv } = pair();
      const A = await phone(a, { ackTimeoutMs: 3000 });
      const B = await phone(b);
      const sentTexts = Array.from({ length: 200 }, (_, i) => `burst ${i + 1}`);
      const ids = sentTexts.map((t) => A.client.send(conv, t));
      await until(() => B.log.messages.length >= 200 && A.log.sent.length === 200, "all 200 delivered and acked", 10_000);
      await pause(100);
      assert.equal(B.log.messages.length, 200);
      assert.deepEqual(texts(B.log), sentTexts);
      assert.deepEqual(B.log.messages.map((m) => m.id), ids);
      const seqs = B.log.messages.map((m) => m.seq);
      assert.ok(seqs.every((s, i) => i === 0 || s > seqs[i - 1]!), "seqs increase");
      assert.equal(A.client.pending().length, 0);
    });

    test("group conversation (dev group of users 1-4): a member who was offline gets the missed group messages", async () => {
      const fresh = await freshServer();
      const group = fresh.store.seedDev(4).at(-1)!;
      assert.deepEqual(group.members, [1, 2, 3, 4]);
      const port = fresh.server.port;
      const [U1, U2, U3, U4] = await Promise.all([1, 2, 3, 4].map((id) => phone(id, { port })));

      U1!.client.send(group.id, "hello group");
      await until(() => [U2, U3, U4].every((u) => u!.log.messages.length === 1), "all get the first");

      U4!.net.goOffline();
      U1!.client.send(group.id, "from 1");
      U2!.client.send(group.id, "from 2");
      U3!.client.send(group.id, "from 3");
      await until(() => U1!.log.sent.length === 2 && U2!.log.sent.length === 1 && U3!.log.sent.length === 1, "all stored");
      await pause(100);
      assert.equal(U4!.log.messages.length, 1, "U4 missed them");

      U4!.client.reconnectNow();
      await until(() => U4!.log.messages.length === 4, "U4 catches up");
      const missed = U4!.log.messages.slice(1);
      assert.deepEqual(missed.map((m) => m.text).sort(), ["from 1", "from 2", "from 3"]);
      assert.ok(missed.every((m) => m.fromSync && m.conversationId === group.id));
      assert.deepEqual(missed.map((m) => m.from).sort(), [1, 2, 3]);
      // The other members see U4's delivered receipt for the group.
      const last = missed.at(-1)!.seq;
      await until(() => U1!.log.delivered.some((d) => d.by === 4 && d.seq === last), "U1 sees delivered by 4");
    });
  });
}
