/**
 * End-to-end smoke test of the REST API against a running server.
 * Mirrors the TA's grading checks for "Registration and persistent storage"
 * and "Group chat".
 *
 *   npm run dev            # in one terminal
 *   npm run test:smoke     # in another (BASE_URL defaults to http://localhost:4000)
 */
import "dotenv/config";
import pg from "pg";

const BASE = process.env.BASE_URL ?? "http://localhost:4000";
const run = Date.now().toString(36);
let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, extra?: unknown) {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}`, extra ?? "");
  }
}

async function api(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function registerUser(name: string) {
  const r = await api("POST", "/api/auth/register", undefined, {
    username: `${name}_${run}`,
    password: "secret123",
    displayName: name,
  });
  if (r.status !== 201) throw new Error(`register ${name} failed: ${JSON.stringify(r.data)}`);
  return { token: r.data.token as string, id: r.data.user.id as number, username: r.data.user.username as string };
}

async function main() {
  console.log(`Smoke test against ${BASE}\n`);

  console.log("Auth");
  const health = await api("GET", "/api/health");
  check("health endpoint reports database up", health.status === 200 && health.data.database === "up");

  const alice = await registerUser("Alice");
  const bob = await registerUser("Bob");
  const carol = await registerUser("Carol");
  const dave = await registerUser("Dave");
  check("register returns a token", typeof alice.token === "string");

  const dup = await api("POST", "/api/auth/register", undefined, { username: alice.username, password: "secret123" });
  check("duplicate username rejected (409)", dup.status === 409);

  const badPw = await api("POST", "/api/auth/login", undefined, { username: alice.username, password: "wrong-pass" });
  check("wrong password rejected (401)", badPw.status === 401);

  const login = await api("POST", "/api/auth/login", undefined, { username: alice.username.toUpperCase(), password: "secret123" });
  check("login works (username case-insensitive)", login.status === 200 && login.data.user.id === alice.id);
  const aliceDevice2 = login.data.token as string;

  const noToken = await api("GET", "/api/conversations");
  check("protected route without token -> 401", noToken.status === 401);
  const badToken = await api("GET", "/api/conversations", "not.a.jwt");
  check("protected route with forged token -> 401", badToken.status === 401);

  if (process.env.DATABASE_URL) {
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const { rows } = await db.query("SELECT password_hash FROM users WHERE id = $1", [alice.id]);
    await db.end();
    const hash: string = rows[0]?.password_hash ?? "";
    check("password stored as bcrypt hash, not plain text", hash.startsWith("$2") && !hash.includes("secret123"));
  }
  const me = await api("GET", "/api/auth/me", alice.token);
  check("/me never exposes passwordHash", me.status === 200 && !("passwordHash" in me.data.user));

  console.log("\nDirect messages and history");
  const dm = await api("POST", "/api/conversations/direct", alice.token, { userId: bob.id });
  check("direct chat created", dm.status === 201 && dm.data.conversation.type === "DIRECT");
  const dmAgain = await api("POST", "/api/conversations/direct", bob.token, { userId: alice.id });
  check("same direct chat returned for the other user", dmAgain.data.conversation.id === dm.data.conversation.id);
  const dmId = dm.data.conversation.id as number;

  const tricky = 'مرحبا "quotes" {braces} | pipe \\ backslash \\n \\t literal\nreal newline\treal tab  ';
  const sent = await api("POST", `/api/conversations/${dmId}/messages`, alice.token, { content: tricky, clientMessageId: `c-${run}-1` });
  check("message saved", sent.status === 201);
  const retry = await api("POST", `/api/conversations/${dmId}/messages`, alice.token, { content: tricky, clientMessageId: `c-${run}-1` });
  check("retry with same clientMessageId is not duplicated", retry.status === 200 && retry.data.duplicate === true && retry.data.message.id === sent.data.message.id);

  for (let i = 1; i <= 5; i++) {
    await api("POST", `/api/conversations/${dmId}/messages`, i % 2 ? bob.token : alice.token, { content: `dm ${i}` });
  }
  const hist = await api("GET", `/api/conversations/${dmId}/messages`, aliceDevice2);
  const contents = hist.data.messages.map((m: { content: string }) => m.content);
  check("history from a second device has all messages in order", JSON.stringify(contents) === JSON.stringify([tricky, "dm 1", "dm 2", "dm 3", "dm 4", "dm 5"]), contents);
  check("special characters stored exactly as typed", contents[0] === tricky);

  const page = await api("GET", `/api/conversations/${dmId}/messages?limit=2`, alice.token);
  const older = await api("GET", `/api/conversations/${dmId}/messages?limit=2&before=${page.data.messages[0].id}`, alice.token);
  check("history pagination (before=)", page.data.hasMore && older.data.messages.map((m: { content: string }) => m.content).join() === "dm 2,dm 3");

  const outsider = await api("GET", `/api/conversations/${dmId}/messages`, carol.token);
  check("non-member cannot read a direct chat (403)", outsider.status === 403);
  const outsiderSend = await api("POST", `/api/conversations/${dmId}/messages`, carol.token, { content: "hi" });
  check("non-member cannot post in a direct chat (403)", outsiderSend.status === 403);
  const empty = await api("POST", `/api/conversations/${dmId}/messages`, alice.token, { content: "   " });
  check("empty message rejected (400)", empty.status === 400);

  console.log("\nGroups");
  const g = await api("POST", "/api/groups", alice.token, { name: "Networks team", memberIds: [bob.id, carol.id] });
  check("group with 3 members created", g.status === 201 && g.data.conversation.members.length === 3);
  const gid = g.data.conversation.id as number;
  check("creator is OWNER", g.data.conversation.members.find((m: { userId: number }) => m.userId === alice.id)?.role === "OWNER");

  // Carol goes "offline": remember the newest id she has, then others send.
  const carolSync0 = await api("GET", "/api/sync?since=0", carol.token);
  const carolCursor = carolSync0.data.cursor as number;
  for (let i = 1; i <= 3; i++) {
    await api("POST", `/api/conversations/${gid}/messages`, i === 2 ? bob.token : alice.token, { content: `group ${i}` });
  }
  const carolSync = await api("GET", `/api/sync?since=${carolCursor}`, carol.token);
  const missed = carolSync.data.messages.map((m: { content: string }) => m.content);
  check("offline member gets all missed group messages, in order", JSON.stringify(missed) === JSON.stringify(["group 1", "group 2", "group 3"]), missed);
  const carolSyncAgain = await api("GET", `/api/sync?since=${carolSync.data.cursor}`, carol.token);
  check("syncing again from the new cursor returns nothing (exactly once)", carolSyncAgain.data.messages.length === 0);

  // Server-side cursor mode (no `since`): ack, then nothing is missed anymore.
  await api("POST", "/api/sync/ack", carol.token, { messageId: carolSync.data.cursor });
  const serverCursor = await api("GET", "/api/sync", carol.token);
  check("server-side delivery cursor respected after ack", serverCursor.data.messages.length === 0);

  const dmAfter = await api("GET", `/api/conversations/${dmId}/messages?limit=200`, alice.token);
  check("group messages never appear in the one-to-one chat", !dmAfter.data.messages.some((m: { content: string }) => m.content.startsWith("group")));

  const list = await api("GET", "/api/conversations", bob.token);
  const groupSummary = list.data.conversations.find((c: { id: number }) => c.id === gid);
  check("chat list shows group first with last message", list.data.conversations[0].id === gid && groupSummary.lastMessage.content === "group 3");
  // Bob sent "group 2", which marks everything up to it as read for him, so only "group 3" is unread.
  check("unread count = messages from others after Bob's last read", groupSummary.unreadCount === 1, groupSummary.unreadCount);

  // Burst: 20 messages fired at the same moment from two users -> all stored, none lost or duplicated.
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      api("POST", `/api/conversations/${gid}/messages`, i % 2 ? alice.token : carol.token, { content: `burst ${i}`, clientMessageId: `b-${run}-${i}` }),
    ),
  );
  const burst = await api("GET", `/api/conversations/${gid}/messages?limit=200`, bob.token);
  const burstNums = burst.data.messages.filter((m: { content: string }) => m.content.startsWith("burst")).map((m: { content: string }) => Number(m.content.split(" ")[1])).sort((a: number, b: number) => a - b);
  check("concurrent burst of 20: no loss, no duplicates", JSON.stringify(burstNums) === JSON.stringify(Array.from({ length: 20 }, (_, i) => i)), burstNums);

  // Both users open the same direct chat at the same time -> still only one chat.
  const [r1, r2] = await Promise.all([
    api("POST", "/api/conversations/direct", carol.token, { userId: dave.id }),
    api("POST", "/api/conversations/direct", dave.token, { userId: carol.id }),
  ]);
  check("simultaneous direct-chat creation yields one conversation", r1.data.conversation.id === r2.data.conversation.id);

  console.log("\nGroup management");
  const discover = await api("GET", "/api/groups?search=networks", dave.token);
  check("non-member can discover the group", discover.data.groups.some((x: { id: number; isMember: boolean }) => x.id === gid && !x.isMember));
  const join = await api("POST", `/api/groups/${gid}/join`, dave.token);
  check("user joins group", join.status === 200 && join.data.conversation.members.length === 4);
  const daveSync = await api("GET", "/api/sync", dave.token);
  check("new member's offline sync is not flooded with old history", daveSync.data.messages.length === 0);
  const daveHist = await api("GET", `/api/conversations/${gid}/messages?limit=200`, dave.token);
  check("new member can still scroll group history", daveHist.data.messages.length === 23);

  const bobRename = await api("PATCH", `/api/groups/${gid}`, bob.token, { name: "Hacked" });
  check("plain member cannot rename (403)", bobRename.status === 403);
  const promote = await api("PATCH", `/api/groups/${gid}/members/${bob.id}`, alice.token, { role: "ADMIN" });
  check("owner promotes Bob to ADMIN", promote.status === 200);
  const rename = await api("PATCH", `/api/groups/${gid}`, bob.token, { name: "CSEN503 team" });
  check("admin can rename", rename.data.conversation.name === "CSEN503 team");
  const kick = await api("DELETE", `/api/groups/${gid}/members/${dave.id}`, bob.token);
  check("admin removes a member", kick.status === 200 && kick.data.conversation.members.length === 3);
  const kickedRead = await api("GET", `/api/conversations/${gid}/messages`, dave.token);
  check("removed member can no longer read the group (403)", kickedRead.status === 403);
  const kickOwner = await api("DELETE", `/api/groups/${gid}/members/${alice.id}`, bob.token);
  check("owner cannot be removed (403)", kickOwner.status === 403);
  const add = await api("POST", `/api/groups/${gid}/members`, bob.token, { userIds: [dave.id] });
  check("admin adds a member back", add.data.conversation.members.length === 4);

  const leave = await api("POST", `/api/groups/${gid}/leave`, alice.token);
  const afterLeave = await api("GET", `/api/conversations/${gid}`, bob.token);
  check("owner leaves -> ownership passes to the admin", leave.status === 200 && afterLeave.data.conversation.members.find((m: { userId: number }) => m.userId === bob.id)?.role === "OWNER");

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
