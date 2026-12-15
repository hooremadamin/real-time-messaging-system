/** Chat list helpers: names, previews, order. Pure functions. */
import type { ApiMessage, Conversation, Member } from "./api";
import type { UiMessage } from "./thread";

/** A direct chat is named after the other person; a group by its name. */
export function titleOf(c: Conversation, me: number): string {
  if (c.type === "GROUP") return c.name ?? "";
  const other = c.members.find((m) => m.userId !== me) ?? c.members[0];
  return other?.displayName || other?.username || "";
}

/** The other person in a direct chat. */
export const otherMember = (c: Conversation, me: number): Member | undefined =>
  c.type === "DIRECT" ? c.members.find((m) => m.userId !== me) : undefined;

/** One or two letters for the round picture. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const letters = words.length === 1 ? [...words[0]!].slice(0, 2) : [[...words[0]!][0]!, [...words[1]!][0]!];
  return letters.join("").toUpperCase();
}

/** A stable colour (0-5) per chat, so each round picture keeps its colour. */
export const hueOf = (id: number) => Math.abs(id) % 6;

/** Most recent activity first. */
export function sortConversations(list: readonly Conversation[]): Conversation[] {
  const at = (c: Conversation) => Date.parse(c.lastMessage?.createdAt ?? c.lastMessageAt ?? c.createdAt) || 0;
  return [...list].sort((a, b) => at(b) - at(a) || b.id - a.id);
}

/** A message shown on this phone, in the API's shape, for the chat list preview. */
export function asApiMessage(m: UiMessage): ApiMessage {
  return {
    id: m.seq ?? 0,
    conversationId: m.conversationId,
    senderId: m.from,
    content: m.text,
    clientMessageId: m.key,
    createdAt: new Date(m.ts).toISOString(),
  };
}

/** Puts a newer message into the chat list entry (the preview and the order follow it). */
export function withLastMessage(c: Conversation, m: UiMessage): Conversation {
  const current = c.lastMessage;
  const isNewer = !current || (m.seq ?? Number.MAX_SAFE_INTEGER) >= current.id || current.clientMessageId === m.key;
  if (!isNewer) return c;
  const lastMessage = asApiMessage(m);
  return { ...c, lastMessage, lastMessageAt: lastMessage.createdAt };
}

/** The API's message, in the screen's shape. */
export function fromApiMessage(m: ApiMessage): UiMessage {
  return {
    key: m.clientMessageId ?? `db-${m.id}`,
    seq: m.id,
    conversationId: m.conversationId,
    from: m.senderId,
    text: m.content,
    ts: Date.parse(m.createdAt),
  };
}

/** One line of preview text: newlines become spaces. */
export const previewText = (text: string) => text.replace(/\s+/g, " ").trim();
