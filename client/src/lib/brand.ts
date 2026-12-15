/**
 * The Pulse brand in the browser tab: "Pulse" normally, and the signature line
 * "(3) You just got a Pulse!" while there are unread messages, so a classmate
 * who switched tabs sees at a glance that someone wrote.
 */
import { t, type Lang } from "./i18n.ts";

/** Unread messages over all chats (each chat's own count, 0 when missing). */
export function totalUnread(conversations: readonly { unreadCount?: number }[]): number {
  return conversations.reduce((sum, c) => sum + Math.max(0, c.unreadCount ?? 0), 0);
}

export function tabTitle(lang: Lang, unread: number): string {
  return unread > 0 ? t(lang, "tabUnread", { count: unread }) : t(lang, "appName");
}
