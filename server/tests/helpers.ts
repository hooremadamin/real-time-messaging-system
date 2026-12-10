import { WebSocket } from "ws";
import { startServer, type RunningServer } from "../src/app.js";
import type { ServerConfig } from "../src/config.js";
import { createProtocolHandler, type ProtocolHandlerOptions } from "../src/messaging/protocolHandler.js";
import type { Codec } from "../src/protocols/codec.js";
import { customCodec } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import { build, type ProtocolMessage, type ProtocolName } from "../src/protocols/message.js";
import { devAuthenticator, devToken } from "../src/storage/devAuthenticator.js";
import { MemoryStore } from "../src/storage/memoryStore.js";

/** Starts a server with an in-memory store the test can add conversations to. */
export async function startTestServer(
  config: Partial<ServerConfig> = {},
  handlerOptions: Partial<ProtocolHandlerOptions> = {},
): Promise<{ server: RunningServer; store: MemoryStore }> {
  const store = new MemoryStore();
  const handler = createProtocolHandler({ store, auth: devAuthenticator, ...handlerOptions });
  const server = await startServer({ port: 0, ...config }, handler);
  return { server, store };
}

let nextUserId = 1;
/** A user id no other test uses. */
export const newUserId = (): number => nextUserId++;

interface ClientOptions {
  autoPong?: boolean;
  /** Protocol this client sends in (default JSON). */
  protocol?: ProtocolName;
}

/**
 * Test client that records every frame it receives.
 * Binary frames are decoded with the custom protocol and recorded as JSON text,
 * so the same checks work whichever protocol a client uses.
 */
export class TestClient {
  readonly received: string[] = [];
  /** Byte size of every frame received, in order. */
  readonly receivedSizes: number[] = [];
  /** Whether every frame received was binary, in order. */
  readonly receivedBinary: boolean[] = [];
  private constructor(
    readonly socket: WebSocket,
    readonly codec: Codec,
  ) {
    socket.on("message", (d, isBinary) => {
      const frame = d as Buffer;
      this.receivedSizes.push(frame.length);
      this.receivedBinary.push(isBinary);
      if (!isBinary) return void this.received.push(frame.toString());
      try {
        this.received.push(JSON.stringify(customCodec.decode(frame)));
      } catch (error) {
        this.received.push(JSON.stringify({ undecodable: (error as Error).message }));
      }
    });
  }

  static async connect(port: number, opts: ClientOptions = {}): Promise<TestClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: opts.autoPong ?? true });
    const client = new TestClient(socket, opts.protocol === "custom" ? customCodec : jsonCodec);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return client;
  }

  /** Connect and log in as `userId` with a dev token; waits until the offline sync is done. */
  static async login(port: number, userId: number, opts: ClientOptions & { since?: number } = {}): Promise<TestClient> {
    const client = await TestClient.connect(port, opts);
    client.send(build.hello(devToken(userId), opts.since ?? 0));
    await client.waitFor((m) => m.includes('"sync_done"'));
    return client;
  }

  /** Send a chat message to a conversation in this client's protocol. Returns its message id. */
  chat(conversationId: number, text: string): string {
    const message = build.chat(conversationId, text);
    this.send(message);
    return message.id;
  }

  /**
   * A string or Buffer is sent as it is (a raw text or binary frame).
   * An object is encoded in this client's protocol; for the JSON protocol it is
   * sent with JSON.stringify unchecked, so tests can send invalid messages.
   */
  send(obj: unknown): void {
    if (typeof obj === "string" || Buffer.isBuffer(obj)) this.socket.send(obj);
    else if (this.codec === jsonCodec) this.socket.send(JSON.stringify(obj));
    else this.socket.send(this.codec.encode(obj as ProtocolMessage));
  }

  async waitFor(predicate: (m: string) => boolean, timeoutMs = 2000): Promise<string> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const found = this.received.find(predicate);
      if (found) return found;
      await sleep(5);
    }
    throw new Error("timed out waiting for message");
  }

  messagesOfType(type: string): any[] {
    return this.received.map((m) => JSON.parse(m)).filter((m) => m.type === type);
  }

  /** Chat messages received so far (live and from syncs), in arrival order. */
  chats(): any[] {
    return this.messagesOfType("chat");
  }

  /**
   * Simulates airplane mode: the phone stops reading from the network without
   * closing anything. The server's TCP connection still looks open, so it keeps
   * "sending" to it, and nothing arrives. Later frames are not recorded.
   */
  goOffline(): void {
    (this.socket as unknown as { _socket: { pause(): void } })._socket.pause();
    this.socket.removeAllListeners("message");
  }

  /** Highest seq received so far: what a real client would send as `since` when it reconnects. */
  lastSeq(): number {
    return Math.max(0, ...this.chats().map((m) => m.seq as number), ...this.messagesOfType("ack").map((a) => a.seq as number));
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitUntil(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
    await sleep(10);
  }
}
