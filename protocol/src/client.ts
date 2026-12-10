import type { Codec, Frame } from "./codec.js";
import { customCodec } from "./customCodec.js";
import { jsonCodec } from "./jsonCodec.js";
import { build, validate, type ChatMessage, type ErrorCode, type ProtocolMessage, type ProtocolName } from "./message.js";

/**
 * The phone side of the protocol (Person 2), for the React app (Person 3).
 *
 * The app only calls `send(conversationId, text)` and listens for events. This
 * module does the rest of the reliability rules from docs/protocols.md:
 *
 *  - encodes and decodes in the chosen protocol (JSON or custom binary), and can
 *    switch protocol at runtime with `setProtocol()` (it reconnects with a new hello);
 *  - keeps every message it sends in an outbox (saved in localStorage) until the
 *    server's ack says it is stored, and re-sends it with the SAME id otherwise;
 *  - after `maxAttempts` sends with no ack, reports the message as failed, so a
 *    message is never lost silently (`retry(id)` tries again);
 *  - remembers the highest seq it has (also in localStorage) and sends it as
 *    `since` on every (re)connection, so missed messages come back;
 *  - sends the outbox only after the offline sync is done (sync_done), so the
 *    missed history always comes before the phone's own new messages;
 *  - ignores a message it already has, so nothing is shown twice. If an ack was
 *    lost and the phone's own message comes back in the sync, that counts as the
 *    ack: it is reported as "sent", not as a new "message";
 *  - never sends a `delivered` receipt for its own messages;
 *  - reconnects by itself, waiting a little longer after each failed try;
 *  - sends `delivered` receipts, and sends them again after the next sync if the
 *    connection may have died before they reached the server;
 *  - if the server fails during the login or the offline sync (an error that
 *    answers the hello, e.g. INTERNAL from the database), it drops that
 *    connection and tries again, instead of waiting forever for sync_done.
 *
 * A dead connection (airplane mode, Wi-Fi gone) often looks open to the phone.
 * Three things catch it:
 *  - a sent message with no ack within `ackTimeoutMs` makes the client drop the
 *    connection and reconnect;
 *  - KEEPALIVE: when nothing has arrived for `keepaliveIntervalMs`, the client
 *    sends a `ping`; if no frame at all arrives within `ackTimeoutMs` after it,
 *    the connection is dropped and a new one opened. This catches a phone that
 *    only receives and so never waits for an ack. Every `pong` also gives the
 *    round-trip time ("rtt" event);
 *  - NETWORK EVENTS (`autoNetworkEvents`): the browser's "online" event reconnects
 *    at once, and when the app comes back to the foreground ("visibilitychange")
 *    the client reconnects, or, if it looks connected, sends a ping to check.
 *
 * SERVER RESET. If the server's message log was replaced (new database, in-memory
 * server restarted), the phone's saved `since` belongs to the old log and means
 * nothing in the new one. hello_ok carries the log's id (`logId`); the client
 * saves it, and when it changes, it forgets its seq and the ids it has seen and
 * reconnects at once with since = 0, so it gets the whole new log. This works
 * however many messages the new log already has. As an extra check (e.g. a phone
 * that saved no logId yet), a sync_done whose seq is below the phone's `since`
 * means the same thing.
 *
 * Storage errors (e.g. Safari private mode's QuotaExceededError) are ignored:
 * the client keeps working from memory and never throws because of storage.
 */

export type ConnectionStatus = "connecting" | "online" | "offline";

/** Where the outbox and the last seq are saved. `localStorage` fits as is. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The parts of a browser WebSocket this module uses. */
export interface WebSocketLike {
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(): void;
  addEventListener(type: "open" | "close" | "error" | "message", listener: (event: any) => void): void;
}

export interface ChatClientOptions {
  /** e.g. "ws://192.168.1.20:3000" */
  url: string;
  /** Login token (JWT from Person 4's login). */
  token: string;
  /** Default "json". Can be changed later with `setProtocol()`. */
  protocol?: ProtocolName;
  /** Default: localStorage in a browser, otherwise kept in memory. */
  storage?: KeyValueStore;
  /** Prefix of the saved keys. Use one per user, e.g. `chat:${username}`, so two accounts on one phone stay apart. */
  storageKey?: string;
  /** Default: `new WebSocket(url)`. */
  createSocket?: (url: string) => WebSocketLike;
  /** How long to wait for an ack (or for any frame after a ping) before treating the connection as dead. Default 3000 ms. */
  ackTimeoutMs?: number;
  /** Sends of one message before it is reported as failed. Default 5. */
  maxAttempts?: number;
  /** Waits between reconnect tries; the last one repeats. Default 0.5 s, 1 s, 2 s, 4 s, 8 s. */
  reconnectDelaysMs?: number[];
  /** Send `delivered` receipts as messages arrive. Default true. */
  autoDelivered?: boolean;
  /** Send a ping after this long with nothing received. Default 10000 ms; 0 turns the keepalive off. */
  keepaliveIntervalMs?: number;
  /** Listen to the browser's "online" and "visibilitychange" events. Default true. */
  autoNetworkEvents?: boolean;
}

/** A message this phone sent that is not stored on the server yet. */
export interface OutgoingMessage {
  id: string;
  conversationId: number;
  text: string;
  ts: number;
  /** "sending": waiting for the server's ack. "failed": given up; `retry(id)` or `discard(id)`. */
  status: "sending" | "failed";
  attempts: number;
}

/** A message from the server: someone else's, or this user's from another device. */
export interface IncomingMessage {
  id: string;
  conversationId: number;
  seq: number;
  from: number;
  text: string;
  ts: number;
  /** True if it was missed while offline and came with the sync after (re)connecting. */
  fromSync: boolean;
}

export interface ChatClientEvents {
  status: ConnectionStatus;
  /** Logged in. */
  ready: { userId: number; protocol: ProtocolName };
  message: IncomingMessage;
  /** The server stored one of our messages: show it as "sent". */
  sent: { id: string; seq: number };
  /** One of our messages could not be sent: show it as "failed". */
  failed: { id: string; code?: ErrorCode; reason: string };
  /** `by` has every message of the conversation up to `seq`: show "delivered". */
  delivered: { conversationId: number; seq: number; by: number };
  /** All messages missed while offline have arrived. */
  synced: { seq: number };
  /** An error from the server that is not about one message, e.g. UNAUTHORIZED. */
  error: { code: ErrorCode; reason: string };
  /** Round-trip time of a keepalive ping, in milliseconds. */
  rtt: { ms: number };
}

type Listener<K extends keyof ChatClientEvents> = (event: ChatClientEvents[K]) => void;

/** Errors after which re-sending the same message cannot help. */
const PERMANENT: readonly ErrorCode[] = ["INVALID", "MALFORMED", "NOT_MEMBER", "UNEXPECTED_TYPE", "WRONG_PROTOCOL", "UNSUPPORTED_VERSION"];

/** How many recent message ids to remember for spotting duplicates. */
const SEEN_IDS_KEPT = 2000;

function memoryStore(): KeyValueStore {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

const codecFor = (name: ProtocolName | undefined): Codec => (name === "custom" ? customCodec : jsonCodec);

/** The browser globals the network events use; all optional, so Node and tests work without them. */
interface BrowserGlobals {
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
  document?: {
    visibilityState?: string;
    addEventListener?: (type: string, listener: () => void) => void;
    removeEventListener?: (type: string, listener: () => void) => void;
  };
}

export class ChatClient {
  private codec: Codec;
  private readonly storage: KeyValueStore;
  private readonly key: string;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly ackTimeoutMs: number;
  private readonly maxAttempts: number;
  private readonly reconnectDelaysMs: number[];
  private readonly autoDelivered: boolean;
  private readonly keepaliveIntervalMs: number;
  private readonly autoNetworkEvents: boolean;

  private socket?: WebSocketLike;
  /** hello_ok received on the current socket. */
  private identified = false;
  /** Between hello_ok and sync_done. */
  private syncing = false;
  private stopped = false;
  private authFailed = false;
  private reconnectTries = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  /** The one keepalive timer: either "ping when idle" or "drop if nothing answers the ping". */
  private liveTimer?: ReturnType<typeof setTimeout>;
  /**
   * The last ping sent and when, to measure the round-trip time when its pong
   * comes, and the receipts written before it, which its pong confirms.
   */
  private lastPing?: { id: string; at: number; receipts?: Map<number, number> };
  /** Id of the hello sent on the current socket: an error that refers to it means the login or sync failed. */
  private helloId?: string;
  private networkListeners?: { online: () => void; visibility: () => void };
  private readonly ackTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Map<keyof ChatClientEvents, Set<(event: any) => void>>();

  /** The logged-in user, from hello_ok. */
  private myUserId?: number;
  /** Highest seq this phone has. Sent as `since` when (re)connecting. */
  private lastSeq: number;
  /** The server log `lastSeq` belongs to, from hello_ok (saved). Undefined until the first hello_ok. */
  private logId?: string;
  private readonly outbox = new Map<string, OutgoingMessage>();
  private readonly seenIds = new Set<string>();
  /**
   * Receipts owed: the highest seq per conversation to tell the server about.
   * Received during a sync, they are sent at sync_done (one per conversation).
   * Live ones are sent at once but stay here until a pong shows the server got
   * them; if the connection dies first, they are sent again after the next sync.
   */
  private readonly receipts = new Map<number, number>();

  constructor(private readonly options: ChatClientOptions) {
    this.codec = codecFor(options.protocol);
    this.storage = options.storage ?? (globalThis as { localStorage?: KeyValueStore }).localStorage ?? memoryStore();
    this.key = options.storageKey ?? "chat";
    this.createSocket = options.createSocket ?? ((url) => new (globalThis as any).WebSocket(url) as WebSocketLike);
    this.ackTimeoutMs = options.ackTimeoutMs ?? 3000;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? [500, 1000, 2000, 4000, 8000];
    this.autoDelivered = options.autoDelivered ?? true;
    this.keepaliveIntervalMs = options.keepaliveIntervalMs ?? 10_000;
    this.autoNetworkEvents = options.autoNetworkEvents ?? true;

    this.lastSeq = Number(this.readItem("since")) || 0;
    this.logId = this.readItem("log") ?? undefined;
    try {
      for (const m of JSON.parse(this.readItem("outbox") ?? "[]") as OutgoingMessage[]) {
        this.outbox.set(m.id, { ...m, attempts: m.status === "sending" ? 0 : m.attempts });
      }
    } catch {
      // a damaged outbox is dropped rather than blocking the app
    }
  }

  // ---------------------------------------------------------------- public API

  /** Connects, and keeps reconnecting until `close()`. Calling it again starts over with one fresh connection. */
  connect(): void {
    this.stopped = false;
    this.authFailed = false;
    // Called twice (e.g. React StrictMode): drop the first socket instead of leaking it.
    clearTimeout(this.reconnectTimer);
    this.dropSocket();
    this.listenToNetworkEvents();
    this.openSocket();
  }

  /** Disconnects for good (e.g. on logout). Unsent messages stay saved for next time. */
  close(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.clearLiveTimer();
    this.stopListeningToNetworkEvents();
    this.dropSocket();
    this.emit("status", "offline");
  }

  /** Reconnect at once, e.g. when the browser fires "online". */
  reconnectNow(): void {
    if (this.stopped) return;
    this.reconnectTries = 0;
    this.dropSocket();
    this.openSocket();
  }

  /** The protocol in use now. */
  get protocol(): ProtocolName {
    return this.codec.name;
  }

  /**
   * Switches protocol at runtime. If connected, the connection is replaced by a new
   * one that logs in (hello) in the new protocol; messages not acked yet are sent
   * again after its sync.
   */
  setProtocol(name: ProtocolName): void {
    if (name === this.codec.name) return;
    this.codec = codecFor(name);
    if (this.socket) this.reconnectNow();
  }

  /**
   * Queues a message and sends it as soon as the phone is online.
   * Returns its id; the "sent" or "failed" event later names the same id.
   * Throws ProtocolError if the message is not valid (e.g. text too long).
   */
  send(conversationId: number, text: string): string {
    const message = validate(build.chat(conversationId, text));
    const out: OutgoingMessage = { id: message.id, conversationId, text, ts: message.ts, status: "sending", attempts: 0 };
    this.outbox.set(out.id, out);
    this.saveOutbox();
    if (this.canTransmit()) this.transmit(out);
    return out.id;
  }

  /** Tries a failed message again. */
  retry(id: string): void {
    const out = this.outbox.get(id);
    if (!out || out.status !== "failed") return;
    out.status = "sending";
    out.attempts = 0;
    this.saveOutbox();
    if (this.canTransmit()) this.transmit(out);
  }

  /** Forgets a failed message. */
  discard(id: string): void {
    this.clearAckTimer(id);
    if (this.outbox.delete(id)) this.saveOutbox();
  }

  /** Messages not yet stored on the server, oldest first: show them in the chat as "sending" or "failed". */
  pending(): OutgoingMessage[] {
    return [...this.outbox.values()].map((m) => ({ ...m }));
  }

  /** Sends a receipt yourself, e.g. only once a chat is actually opened (with `autoDelivered: false`). */
  markDelivered(conversationId: number, seq: number): void {
    if (this.identified) this.write(build.delivered(conversationId, seq));
  }

  /** Listen for an event. Returns a function that stops listening. */
  on<K extends keyof ChatClientEvents>(type: K, listener: Listener<K>): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
    return () => void set.delete(listener);
  }

  // ------------------------------------------------------------- connection

  private openSocket(): void {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.emit("status", "connecting");
    let socket: WebSocketLike;
    try {
      socket = this.createSocket(this.options.url);
    } catch {
      return this.scheduleReconnect();
    }
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    // Every handler first checks the socket is still the current one: an old,
    // abandoned socket can still fire events later.
    socket.addEventListener("open", () => {
      if (socket !== this.socket) return;
      const hello = build.hello(this.options.token, this.lastSeq);
      this.helloId = hello.id;
      this.write(hello);
      // A hello that gets no answer at all means a dead connection too.
      this.expectAnswer();
    });
    socket.addEventListener("message", (event: { data: unknown }) => {
      if (socket === this.socket) this.onFrame(event.data);
    });
    socket.addEventListener("close", () => {
      if (socket !== this.socket) return;
      this.socket = undefined;
      this.onDisconnected();
      this.scheduleReconnect();
    });
  }

  /** Abandons the current socket without waiting for it: on a dead network, closing can take minutes. */
  private dropSocket(): void {
    const socket = this.socket;
    if (!socket) return;
    this.socket = undefined;
    this.onDisconnected();
    try {
      socket.close();
    } catch {
      // already closed
    }
  }

  private onDisconnected(): void {
    this.identified = false;
    this.syncing = false;
    this.clearLiveTimer();
    for (const id of [...this.ackTimers.keys()]) this.clearAckTimer(id);
    this.emit("status", "offline");
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.authFailed) return;
    const delays = this.reconnectDelaysMs;
    const delay = delays[Math.min(this.reconnectTries, delays.length - 1)] ?? 1000;
    this.reconnectTries++;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.openSocket(), delay);
  }

  private write(message: ProtocolMessage): void {
    try {
      this.socket?.send(this.codec.encode(message));
    } catch {
      // the socket is closing; the close handler reconnects and the outbox re-sends
    }
  }

  // -------------------------------------------------------------- keepalive

  /** After any frame: the connection is alive, so wait a full interval of silence before pinging. */
  private waitForSilence(): void {
    this.clearLiveTimer();
    if (this.keepaliveIntervalMs <= 0 || !this.socket) return;
    if (!this.identified) return this.expectAnswer(); // still waiting for hello_ok
    this.liveTimer = setTimeout(() => this.ping(), this.keepaliveIntervalMs);
  }

  /** Sends a ping and expects some frame back within ackTimeoutMs. */
  private ping(): void {
    if (!this.socket || !this.identified) return;
    const ping = build.ping();
    // During a sync the owed receipts are not written yet, so this pong cannot confirm them.
    const receipts = this.syncing ? undefined : new Map(this.receipts);
    this.lastPing = { id: ping.id, at: Date.now(), receipts };
    this.write(ping);
    this.expectAnswer();
  }

  /** If no frame at all arrives within ackTimeoutMs, the connection is dead: reconnect. */
  private expectAnswer(): void {
    this.clearLiveTimer();
    if (this.keepaliveIntervalMs <= 0 || !this.socket) return;
    this.liveTimer = setTimeout(() => {
      this.liveTimer = undefined;
      this.reconnectNow();
    }, this.ackTimeoutMs);
  }

  private clearLiveTimer(): void {
    clearTimeout(this.liveTimer);
    this.liveTimer = undefined;
  }

  // --------------------------------------------------------- network events

  private listenToNetworkEvents(): void {
    if (!this.autoNetworkEvents || this.networkListeners) return;
    const g = globalThis as BrowserGlobals;
    const online = () => {
      if (!this.authFailed) this.reconnectNow();
    };
    const visibility = () => {
      if (this.stopped || this.authFailed || g.document?.visibilityState !== "visible") return;
      // Back in the foreground: the connection may have died while the app slept.
      if (this.identified) this.ping();
      else this.reconnectNow();
    };
    this.networkListeners = { online, visibility };
    if (typeof g.addEventListener === "function") g.addEventListener("online", online);
    if (typeof g.document?.addEventListener === "function") g.document.addEventListener("visibilitychange", visibility);
  }

  private stopListeningToNetworkEvents(): void {
    const l = this.networkListeners;
    if (!l) return;
    this.networkListeners = undefined;
    const g = globalThis as BrowserGlobals;
    if (typeof g.removeEventListener === "function") g.removeEventListener("online", l.online);
    if (typeof g.document?.removeEventListener === "function") g.document.removeEventListener("visibilitychange", l.visibility);
  }

  // ---------------------------------------------------------------- receive

  private onFrame(data: unknown): void {
    // Any frame at all shows the connection is alive.
    this.waitForSilence();
    // The custom protocol uses binary frames only; a text frame is the transport's "connected" greeting.
    if (typeof data === "string" && this.codec.name === "custom") return;
    const frame: Frame = typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer);
    let message: ProtocolMessage;
    try {
      message = this.codec.decode(frame);
    } catch {
      return; // not a protocol message (e.g. the JSON "connected" greeting)
    }

    switch (message.type) {
      case "hello_ok":
        if (this.logId !== undefined && message.logId !== this.logId) {
          // Another log than the one our `since` belongs to: the server was reset.
          // Loops cannot happen: the next hello_ok carries the logId saved here.
          this.setLogId(message.logId);
          return this.startOver();
        }
        this.setLogId(message.logId);
        this.identified = true;
        this.syncing = true;
        this.myUserId = message.userId;
        // Owed receipts are kept: they are sent again at this sync's sync_done.
        this.waitForSilence(); // now identified: switch from "expect an answer" to the idle keepalive
        this.emit("status", "online");
        this.emit("ready", { userId: message.userId, protocol: message.protocol });
        // The outbox is sent after sync_done, so the missed history comes first.
        break;

      case "chat":
        this.onChat(message);
        break;

      case "ack": {
        this.setLastSeq(message.seq);
        if (this.outbox.has(message.ackId)) this.confirmSent(message.ackId, message.seq);
        break; // otherwise a repeated ack for a message already confirmed
      }

      case "delivered":
        if (message.by !== undefined) this.emit("delivered", { conversationId: message.conversationId, seq: message.seq, by: message.by });
        break;

      case "sync_done":
        this.onSyncDone(message.seq);
        break;

      case "pong":
        if (this.lastPing?.id === message.pingId) {
          this.emit("rtt", { ms: Date.now() - this.lastPing.at });
          // The server answers frames in order, so it has read every receipt written before the ping.
          for (const [conversationId, seq] of this.lastPing.receipts ?? []) {
            if (this.receipts.get(conversationId) === seq) this.receipts.delete(conversationId);
          }
          this.lastPing = undefined;
        }
        break;

      case "error": {
        const out = message.refId ? this.outbox.get(message.refId) : undefined;
        if (out && PERMANENT.includes(message.code)) return this.markFailed(out, message.reason, message.code);
        if (out) return; // e.g. INTERNAL: the ack timer will re-send it
        if (message.code === "UNAUTHORIZED") {
          this.authFailed = true; // reconnecting with the same token cannot help
          this.emit("error", { code: message.code, reason: message.reason });
          return this.dropSocket();
        }
        this.emit("error", { code: message.code, reason: message.reason });
        if (message.refId !== undefined && message.refId === this.helloId) {
          // The login or the offline sync failed on the server (e.g. the database):
          // no sync_done will come, and nothing would ever be sent. Try again later.
          this.dropSocket();
          this.scheduleReconnect();
        }
        break;
      }
    }
  }

  private onChat(message: ChatMessage): void {
    if (message.seq === undefined || message.from === undefined) return;
    // Our own message, still waiting for its ack: the ack was lost and the message
    // came back in the sync. It is stored, so this IS the ack; it is not a new message.
    if (this.outbox.has(message.id)) {
      this.confirmSent(message.id, message.seq);
      return;
    }
    // Already have it? The seq check covers almost everything (seqs arrive in
    // increasing order); the id check is a second guard.
    if (message.seq <= this.lastSeq || this.seenIds.has(message.id)) return;
    this.remember(message.id);
    this.setLastSeq(message.seq);
    // Our own message from another device is shown, but needs no receipt.
    const own = message.from === this.myUserId;
    this.emit("message", {
      id: message.id,
      conversationId: message.conversationId,
      seq: message.seq,
      from: message.from,
      text: message.text,
      ts: message.ts,
      fromSync: this.syncing,
    });
    if (!this.autoDelivered || own) return;
    this.receipts.set(message.conversationId, message.seq);
    if (!this.syncing) this.write(build.delivered(message.conversationId, message.seq));
  }

  private onSyncDone(seq: number): void {
    this.syncing = false;
    // The server has less than we already had: its log was reset. This cannot
    // loop: after startOver our seq is 0, and a sync_done seq is never below 0.
    if (seq < this.lastSeq) return this.startOver();
    this.setLastSeq(seq);
    this.reconnectTries = 0; // a full login and sync worked
    // Every receipt owed: the ones from this sync, and any that may have died with the last connection.
    for (const [conversationId, receiptSeq] of this.receipts) this.write(build.delivered(conversationId, receiptSeq));
    this.emit("synced", { seq });
    // Now send everything not acked yet, with the same ids, after the missed history.
    for (const out of this.outbox.values()) if (out.status === "sending") this.transmit(out);
  }

  /** The server's log was reset: forget our place in the old one and sync again from 0. */
  private startOver(): void {
    this.lastSeq = 0;
    this.writeItem("since", "0");
    this.seenIds.clear();
    this.receipts.clear(); // seqs of the old log mean nothing in the new one
    this.reconnectNow();
  }

  // ------------------------------------------------------------------- send

  /** Messages go out only once logged in and the offline sync is finished. */
  private canTransmit(): boolean {
    return this.identified && !this.syncing;
  }

  private transmit(out: OutgoingMessage): void {
    if (out.attempts >= this.maxAttempts) return this.markFailed(out, `no acknowledgement after ${out.attempts} attempts`);
    out.attempts++;
    this.saveOutbox();
    this.write({ ...build.chat(out.conversationId, out.text, out.id), ts: out.ts });
    this.clearAckTimer(out.id);
    this.ackTimers.set(
      out.id,
      setTimeout(() => {
        this.ackTimers.delete(out.id);
        // No ack in time: the connection is probably dead even if it looks open.
        // Reconnecting re-sends every unacked message, this one included.
        if (this.outbox.get(out.id)?.status === "sending" && this.socket) this.reconnectNow();
      }, this.ackTimeoutMs),
    );
  }

  /** The server has stored our message `id` with this seq. */
  private confirmSent(id: string, seq: number): void {
    this.clearAckTimer(id);
    this.outbox.delete(id);
    this.saveOutbox();
    this.remember(id);
    this.setLastSeq(seq);
    this.emit("sent", { id, seq });
  }

  private markFailed(out: OutgoingMessage, reason: string, code?: ErrorCode): void {
    this.clearAckTimer(out.id);
    out.status = "failed";
    this.saveOutbox();
    this.emit("failed", { id: out.id, code, reason });
  }

  // ------------------------------------------------------------------ state

  private clearAckTimer(id: string): void {
    clearTimeout(this.ackTimers.get(id));
    this.ackTimers.delete(id);
  }

  private setLastSeq(seq: number): void {
    if (seq <= this.lastSeq) return;
    this.lastSeq = seq;
    this.writeItem("since", String(seq));
  }

  private setLogId(logId: string): void {
    if (logId === this.logId) return;
    this.logId = logId;
    this.writeItem("log", logId);
  }

  private remember(id: string): void {
    this.seenIds.add(id);
    if (this.seenIds.size > SEEN_IDS_KEPT) this.seenIds.delete(this.seenIds.values().next().value!);
  }

  private saveOutbox(): void {
    this.writeItem("outbox", JSON.stringify([...this.outbox.values()]));
  }

  /** Reads a saved value; null if storage is unavailable. */
  private readItem(name: string): string | null {
    try {
      return this.storage.getItem(`${this.key}:${name}`);
    } catch {
      return null;
    }
  }

  /** Saves a value; if storage is full or blocked (Safari private mode), the client carries on from memory. */
  private writeItem(name: string, value: string): void {
    try {
      this.storage.setItem(`${this.key}:${name}`, value);
    } catch {
      // not saved: only matters if the app is closed before the next successful save
    }
  }

  private emit<K extends keyof ChatClientEvents>(type: K, event: ChatClientEvents[K]): void {
    for (const listener of this.listeners.get(type) ?? []) {
      try {
        listener(event);
      } catch (error) {
        console.error(`ChatClient "${type}" listener failed:`, error);
      }
    }
  }
}
