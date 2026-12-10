import type { Codec, Frame } from "./codec.js";
import { customCodec } from "./customCodec.js";
import { jsonCodec } from "./jsonCodec.js";
import { build, validate, type ErrorCode, type ProtocolMessage, type ProtocolName } from "./message.js";

/**
 * The phone side of the protocol (Person 2), for the React app (Person 3).
 *
 * The app only calls `send(conversationId, text)` and listens for events. This
 * module does the rest of the reliability rules from docs/protocols.md:
 *
 *  - encodes and decodes in the chosen protocol (JSON or custom binary);
 *  - keeps every message it sends in an outbox (saved in localStorage) until the
 *    server's ack says it is stored, and re-sends it with the SAME id otherwise;
 *  - after `maxAttempts` sends with no ack, reports the message as failed, so a
 *    message is never lost silently (`retry(id)` tries again);
 *  - remembers the highest seq it has (also in localStorage) and sends it as
 *    `since` on every (re)connection, so missed messages come back;
 *  - ignores a message it already has, so nothing is shown twice;
 *  - reconnects by itself, waiting a little longer after each failed try;
 *  - sends `delivered` receipts.
 *
 * A dead connection (airplane mode, Wi-Fi gone) often looks open to the phone.
 * Two things catch it: a sent message with no ack within `ackTimeoutMs` makes the
 * client drop the connection and reconnect; and the app should call
 * `reconnectNow()` when the browser fires its "online" event.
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
  /** Default "json". */
  protocol?: ProtocolName;
  /** Default: localStorage in a browser, otherwise kept in memory. */
  storage?: KeyValueStore;
  /** Prefix of the saved keys. Use one per user, e.g. `chat:${username}`, so two accounts on one phone stay apart. */
  storageKey?: string;
  /** Default: `new WebSocket(url)`. */
  createSocket?: (url: string) => WebSocketLike;
  /** How long to wait for an ack before treating the connection as dead. Default 3000 ms. */
  ackTimeoutMs?: number;
  /** Sends of one message before it is reported as failed. Default 5. */
  maxAttempts?: number;
  /** Waits between reconnect tries; the last one repeats. Default 0.5 s, 1 s, 2 s, 4 s, 8 s. */
  reconnectDelaysMs?: number[];
  /** Send `delivered` receipts as messages arrive. Default true. */
  autoDelivered?: boolean;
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

export class ChatClient {
  private readonly codec: Codec;
  private readonly storage: KeyValueStore;
  private readonly key: string;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly ackTimeoutMs: number;
  private readonly maxAttempts: number;
  private readonly reconnectDelaysMs: number[];
  private readonly autoDelivered: boolean;

  private socket?: WebSocketLike;
  /** hello_ok received on the current socket. */
  private identified = false;
  /** Between hello_ok and sync_done. */
  private syncing = false;
  private stopped = false;
  private authFailed = false;
  private reconnectTries = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private readonly ackTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Map<keyof ChatClientEvents, Set<(event: any) => void>>();

  /** Highest seq this phone has. Sent as `since` when (re)connecting. */
  private lastSeq: number;
  private readonly outbox = new Map<string, OutgoingMessage>();
  private readonly seenIds = new Set<string>();
  /** Highest seq per conversation received during a sync, to send one receipt each at the end. */
  private readonly syncReceipts = new Map<number, number>();

  constructor(private readonly options: ChatClientOptions) {
    this.codec = options.protocol === "custom" ? customCodec : jsonCodec;
    this.storage = options.storage ?? (globalThis as { localStorage?: KeyValueStore }).localStorage ?? memoryStore();
    this.key = options.storageKey ?? "chat";
    this.createSocket = options.createSocket ?? ((url) => new (globalThis as any).WebSocket(url) as WebSocketLike);
    this.ackTimeoutMs = options.ackTimeoutMs ?? 3000;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.reconnectDelaysMs = options.reconnectDelaysMs ?? [500, 1000, 2000, 4000, 8000];
    this.autoDelivered = options.autoDelivered ?? true;

    this.lastSeq = Number(this.storage.getItem(`${this.key}:since`)) || 0;
    try {
      for (const m of JSON.parse(this.storage.getItem(`${this.key}:outbox`) ?? "[]") as OutgoingMessage[]) {
        this.outbox.set(m.id, { ...m, attempts: m.status === "sending" ? 0 : m.attempts });
      }
    } catch {
      // a damaged outbox is dropped rather than blocking the app
    }
  }

  // ---------------------------------------------------------------- public API

  /** Connects, and keeps reconnecting until `close()`. */
  connect(): void {
    this.stopped = false;
    this.authFailed = false;
    this.openSocket();
  }

  /** Disconnects for good (e.g. on logout). Unsent messages stay saved for next time. */
  close(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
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
    if (this.identified) this.transmit(out);
    return out.id;
  }

  /** Tries a failed message again. */
  retry(id: string): void {
    const out = this.outbox.get(id);
    if (!out || out.status !== "failed") return;
    out.status = "sending";
    out.attempts = 0;
    this.saveOutbox();
    if (this.identified) this.transmit(out);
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
      if (socket === this.socket) this.write(build.hello(this.options.token, this.lastSeq));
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

  // ---------------------------------------------------------------- receive

  private onFrame(data: unknown): void {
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
        this.identified = true;
        this.syncing = true;
        this.reconnectTries = 0;
        this.syncReceipts.clear();
        this.emit("status", "online");
        this.emit("ready", { userId: message.userId, protocol: message.protocol });
        // Re-send everything not acked yet, with the same ids. The server finishes
        // the sync before it reads these, so the order stays right.
        for (const out of this.outbox.values()) if (out.status === "sending") this.transmit(out);
        break;

      case "chat": {
        if (message.seq === undefined || message.from === undefined) return;
        // Already have it? The seq check covers almost everything (seqs arrive in
        // increasing order); the id check is a second guard.
        if (message.seq <= this.lastSeq || this.seenIds.has(message.id)) return;
        this.remember(message.id);
        this.setLastSeq(message.seq);
        this.emit("message", {
          id: message.id,
          conversationId: message.conversationId,
          seq: message.seq,
          from: message.from,
          text: message.text,
          ts: message.ts,
          fromSync: this.syncing,
        });
        if (!this.autoDelivered) break;
        if (this.syncing) this.syncReceipts.set(message.conversationId, message.seq);
        else this.write(build.delivered(message.conversationId, message.seq));
        break;
      }

      case "ack": {
        this.setLastSeq(message.seq);
        const out = this.outbox.get(message.ackId);
        if (!out) return; // a repeated ack for a message already confirmed
        this.clearAckTimer(out.id);
        this.outbox.delete(out.id);
        this.saveOutbox();
        this.remember(out.id);
        this.emit("sent", { id: out.id, seq: message.seq });
        break;
      }

      case "delivered":
        if (message.by !== undefined) this.emit("delivered", { conversationId: message.conversationId, seq: message.seq, by: message.by });
        break;

      case "sync_done":
        this.syncing = false;
        this.setLastSeq(message.seq);
        for (const [conversationId, seq] of this.syncReceipts) this.write(build.delivered(conversationId, seq));
        this.syncReceipts.clear();
        this.emit("synced", { seq: message.seq });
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
        break;
      }
    }
  }

  // ------------------------------------------------------------------- send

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
    this.storage.setItem(`${this.key}:since`, String(seq));
  }

  private remember(id: string): void {
    this.seenIds.add(id);
    if (this.seenIds.size > SEEN_IDS_KEPT) this.seenIds.delete(this.seenIds.values().next().value!);
  }

  private saveOutbox(): void {
    this.storage.setItem(`${this.key}:outbox`, JSON.stringify([...this.outbox.values()]));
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
