import { WebSocket } from "ws";
import { build } from "../src/protocols/message.js";

/** Test client that records every frame it receives. */
export class TestClient {
  readonly received: string[] = [];
  private constructor(readonly socket: WebSocket) {
    socket.on("message", (d) => this.received.push(d.toString()));
  }

  static async connect(port: number, opts: { autoPong?: boolean } = {}): Promise<TestClient> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`, { autoPong: opts.autoPong ?? true });
    const client = new TestClient(socket);
    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => resolve());
      socket.once("error", reject);
    });
    return client;
  }

  /** Connect and identify as `userId` (waits for the server's hello_ok). */
  static async login(port: number, userId: string, opts: { autoPong?: boolean } = {}): Promise<TestClient> {
    const client = await TestClient.connect(port, opts);
    client.send(build.hello(userId));
    await client.waitFor((m) => m.includes("hello_ok"));
    return client;
  }

  /** Send a chat message in the JSON protocol. Returns its message id. */
  chat(to: string, text: string): string {
    const message = build.chat(to, text);
    this.send(message);
    return message.id;
  }

  send(obj: unknown): void {
    this.socket.send(typeof obj === "string" ? obj : JSON.stringify(obj));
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
