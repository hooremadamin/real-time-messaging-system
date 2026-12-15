/**
 * The messages of one chat, as the screen shows them. Pure functions, no React.
 *
 * Messages reach the app three ways, and the same message can arrive by more
 * than one of them:
 *   1. history from the API (GET /conversations/:id/messages),
 *   2. live, or in the sync after a reconnect, over the WebSocket,
 *   3. typed on this phone and not confirmed yet (the client's outbox).
 * mergeMessages joins them so each message is shown once, in server order.
 */

export interface UiMessage {
  /** The id the sending phone gave the message (UUID). History without one uses "db-<seq>". */
  key: string;
  /** Position in the server's log. Missing while the message is still being sent. */
  seq?: number;
  conversationId: number;
  from: number;
  text: string;
  ts: number;
  /** Only for this user's messages the server has not stored yet. */
  local?: "sending" | "failed";
}

/** Server order (seq). Messages still being sent go last, oldest first. */
export function compareMessages(a: UiMessage, b: UiMessage): number {
  if (a.seq !== undefined && b.seq !== undefined) return a.seq - b.seq;
  if (a.seq !== undefined) return -1;
  if (b.seq !== undefined) return 1;
  return a.ts - b.ts;
}

/**
 * Joins two lists of messages. A message is the same message when it has the
 * same seq (the server's id) or the same key (the sending phone's id), so a
 * message sent from this phone, then confirmed, then also loaded from history
 * is shown once. When both copies are known the stored one wins: it has the
 * seq and the server's time, and is no longer "sending".
 */
export function mergeMessages(current: readonly UiMessage[], incoming: readonly UiMessage[]): UiMessage[] {
  const byKey = new Map<string, UiMessage>();
  const keyBySeq = new Map<number, string>();

  const add = (m: UiMessage) => {
    const existingKey = (m.seq !== undefined ? keyBySeq.get(m.seq) : undefined) ?? (byKey.has(m.key) ? m.key : undefined);
    if (existingKey === undefined) {
      byKey.set(m.key, m);
      if (m.seq !== undefined) keyBySeq.set(m.seq, m.key);
      return;
    }
    const prev = byKey.get(existingKey)!;
    const stored = m.seq !== undefined ? m : prev.seq !== undefined ? prev : undefined;
    const seq = stored?.seq;
    const merged: UiMessage = {
      key: prev.key.startsWith("db-") && !m.key.startsWith("db-") ? m.key : prev.key,
      seq,
      conversationId: prev.conversationId,
      from: prev.from,
      text: (stored ?? m).text,
      ts: (stored ?? m).ts,
    };
    const local = seq !== undefined ? undefined : (m.local ?? prev.local);
    if (local) merged.local = local;
    if (merged.key !== existingKey) byKey.delete(existingKey);
    byKey.set(merged.key, merged);
    if (seq !== undefined) keyBySeq.set(seq, merged.key);
  };

  for (const m of current) add(m);
  for (const m of incoming) add(m);
  return [...byKey.values()].sort(compareMessages);
}

/** Marks one of this user's messages as stored (the server's "ack"). */
export function confirmMessage(messages: readonly UiMessage[], key: string, seq: number): UiMessage[] {
  return mergeMessages(
    messages.filter((m) => m.key !== key),
    messages.filter((m) => m.key === key).map(({ local: _, ...m }) => ({ ...m, seq })),
  );
}

export function setLocalState(messages: readonly UiMessage[], key: string, local: "sending" | "failed"): UiMessage[] {
  return messages.map((m) => (m.key === key && m.seq === undefined ? { ...m, local } : m));
}

export function removeMessage(messages: readonly UiMessage[], key: string): UiMessage[] {
  return messages.filter((m) => m.key !== key);
}

/** What the screen says under one of this user's messages. */
export type Delivery =
  | { state: "sending" }
  | { state: "failed" }
  | { state: "sent" }
  | { state: "delivered" }
  | { state: "partly"; done: number; total: number };

/**
 * Sending -> Sent (the server stored it) -> Delivered (the other phones have it).
 * `deliveredUpTo` = for each member, the highest seq their phone confirmed in
 * this chat (receipts are cumulative, like TCP ACKs).
 */
export function deliveryOf(m: UiMessage, me: number, memberIds: readonly number[], deliveredUpTo: Readonly<Record<number, number>>): Delivery | undefined {
  if (m.from !== me) return undefined;
  if (m.local === "failed") return { state: "failed" };
  if (m.seq === undefined) return { state: "sending" };
  const others = memberIds.filter((id) => id !== me);
  if (others.length === 0) return { state: "sent" };
  const done = others.filter((id) => (deliveredUpTo[id] ?? 0) >= m.seq!).length;
  if (done === others.length) return { state: "delivered" };
  if (done > 0 && others.length > 1) return { state: "partly", done, total: others.length };
  return { state: "sent" };
}

/** Raises each member's "delivered up to" mark; it never goes down. */
export function recordDelivered(marks: Readonly<Record<number, number>>, userId: number, seq: number): Record<number, number> {
  if ((marks[userId] ?? 0) >= seq) return marks as Record<number, number>;
  return { ...marks, [userId]: seq };
}

/** Highest stored seq in the chat, 0 if none: what "mark as read" sends. */
export const lastSeq = (messages: readonly UiMessage[]): number =>
  messages.reduce((max, m) => (m.seq !== undefined && m.seq > max ? m.seq : max), 0);

/** Lowest stored seq: where "show earlier messages" continues from. */
export const firstSeq = (messages: readonly UiMessage[]): number | undefined =>
  messages.reduce<number | undefined>((min, m) => (m.seq !== undefined && (min === undefined || m.seq < min) ? m.seq : min), undefined);

/** Message list with a day heading wherever the day changes. */
export type ThreadItem = { kind: "day"; key: string; ts: number } | { kind: "message"; key: string; message: UiMessage; firstOfRun: boolean };

export function withDayHeadings(messages: readonly UiMessage[]): ThreadItem[] {
  const items: ThreadItem[] = [];
  let lastDay = "";
  let lastFrom: number | undefined;
  for (const m of messages) {
    const d = new Date(m.ts);
    const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (day !== lastDay) {
      items.push({ kind: "day", key: `day-${day}`, ts: m.ts });
      lastDay = day;
      lastFrom = undefined;
    }
    items.push({ kind: "message", key: m.key, message: m, firstOfRun: m.from !== lastFrom });
    lastFrom = m.from;
  }
  return items;
}
