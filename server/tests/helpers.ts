import { WebSocket } from "ws";
import type { Codec } from "../src/protocols/codec.js";
import { customCodec } from "../src/protocols/customCodec.js";
import { jsonCodec } from "../src/protocols/jsonCodec.js";
import { build, type ProtocolMessage, type ProtocolName } from "../src/protocols/message.js";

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

  /** Connect and identify as `userId` (waits for the server's hello_ok). */
  static async login(port: number, userId: string, opts: ClientOptions = {}): Promise<TestClient> {
    const client = await TestClient.connect(port, opts);
    client.send(build.hello(userId));
    await client.waitFor((m) => m.includes("hello_ok"));
    return client;
  }

  /** Send a chat message in this client's protocol. Returns its message id. */
  chat(to: string, text: string): string {
    const message = build.chat(to, text);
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
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitUntil(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("condition not met in time");
    await sleep(10);
  }
}
