/**
 * End-to-end check of DATABASE MODE: Person 4's API + PostgreSQL + Person 2's
 * protocol, through the same ChatClient the phone app uses.
 *
 *   docker compose up -d          (from the project folder)
 *   npm run dev                   (in server/, prints "Storage: PostgreSQL database")
 *   npm run smoke:db [-- http://localhost:3000]
 *
 * Creates two new users each run (names end in a random suffix).
 */
import { ChatClient, type ChatClientEvents, type KeyValueStore } from "../../protocol/src/client.js";
import { jsonCodec } from "../../protocol/src/jsonCodec.js";
import { build } from "../../protocol/src/message.js";

const base = process.argv[2] ?? "http://localhost:3000";
const wsUrl = base.replace(/^http/, "ws");
let failures = 0;

function check(ok: boolean, what: string) {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${what}`);
  if (!ok) failures++;
}

async function api<T>(method: string, route: string, token?: string, body?: unknown): Promise<T> {
  const res = await fetch(`${base}/api${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.status === 204 ? {} : await res.json();
  if (!res.ok) throw new Error(`${method} ${route} -> ${res.status} ${JSON.stringify(json)}`);
  return json as T;
}

function memory(): KeyValueStore {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
}

async function until(cond: () => boolean, what: string, ms = 5000) {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

type Auth = { token: string; user: { id: number; username: string } };
const suffix = Math.random().toString(36).slice(2, 8);
const alice = await api<Auth>("POST", "/auth/register", undefined, { username: `alice_${suffix}`, password: "secret123", displayName: "Alice" });
const bob = await api<Auth>("POST", "/auth/register", undefined, { username: `bob_${suffix}`, password: "secret123", displayName: "Bob" });
check(Boolean(alice.token && bob.token), "two users registered through the API");

const login = await api<Auth>("POST", "/auth/login", undefined, { username: `alice_${suffix}`, password: "secret123" });
check(login.user.id === alice.user.id, "login with the password returns the same user");
const wrong = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: `alice_${suffix}`, password: "nope" }) });
check(wrong.status === 401, "a wrong password is refused (401)");

const { conversation } = await api<{ conversation: { id: number } }>("POST", "/conversations/direct", alice.token, { userId: bob.user.id });

for (const protocol of ["json", "custom"] as const) {
  console.log(`\n${protocol} protocol`);
  const phone = (auth: Auth) => {
    const client = new ChatClient({ url: wsUrl, token: auth.token, protocol, storage: memory(), storageKey: `${auth.user.username}:${protocol}` });
    const got: ChatClientEvents["message"][] = [];
    const sent: ChatClientEvents["sent"][] = [];
    const delivered: ChatClientEvents["delivered"][] = [];
    let ready = false;
    client.on("message", (m) => got.push(m));
    client.on("sent", (s) => sent.push(s));
    client.on("delivered", (d) => delivered.push(d));
    client.on("synced", () => (ready = true));
    client.connect();
    return { client, got, sent, delivered, isReady: () => ready };
  };
  const A = phone(alice);
  const B = phone(bob);
  await until(() => A.isReady() && B.isReady(), "both logged in over WebSocket with their JWT");
  check(true, "both phones logged in over WebSocket with their JWT");

  const id = A.client.send(conversation.id, `hello in ${protocol} ✓ مرحبا`);
  await until(() => A.sent.length === 1 && B.got.length >= 1, "message delivered");
  const live = B.got.find((m) => m.id === id);
  check(live?.text === `hello in ${protocol} ✓ مرحبا`, "Bob receives the message live, text exact (Arabic included)");
  check(A.sent[0]!.seq === live?.seq, "Alice's ack carries the database id of the stored message");
  await until(() => A.delivered.some((d) => d.by === bob.user.id), "delivered receipt");
  check(true, "Alice sees 'delivered by Bob'");

  const { messages } = await api<{ messages: { id: number; clientMessageId: string | null }[] }>("GET", `/conversations/${conversation.id}/messages`, bob.token);
  check(messages.some((m) => m.clientMessageId === id && m.id === live?.seq), "the message is in the database history (GET /messages)");

  // Send the same message id again through a raw socket, as a phone retrying after a lost ack would.
  const raw = new WebSocket(wsUrl);
  await new Promise((r) => raw.addEventListener("open", r));
  const replies: string[] = [];
  raw.addEventListener("message", (e) => replies.push(String(e.data)));
  raw.send(jsonCodec.encode(build.hello(alice.token, 1e9)) as string);
  await until(() => replies.some((r) => r.includes('"sync_done"')), "raw hello");
  raw.send(jsonCodec.encode({ ...build.chat(conversation.id, "retry", id) }) as string);
  await until(() => replies.some((r) => r.includes('"ack"')), "ack for the retry");
  raw.close();
  const after = await api<{ messages: { clientMessageId: string | null }[] }>("GET", `/conversations/${conversation.id}/messages`, bob.token);
  check(after.messages.filter((m) => m.clientMessageId === id).length === 1, "re-sending the same id stores nothing new (no duplicate)");

  A.client.close();
  B.client.close();
}

const outsider = await api<Auth>("POST", "/auth/register", undefined, { username: `eve_${suffix}`, password: "secret123" });
const forbidden = await fetch(`${base}/api/conversations/${conversation.id}/messages`, { headers: { Authorization: `Bearer ${outsider.user && outsider.token}` } });
check(forbidden.status === 403, "a user outside the chat cannot read it (403)");

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
