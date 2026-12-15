/**
 * Person 4's HTTP API (backend/docs/API.md), used for everything that is not
 * real-time: register, log in, people, chats, groups and older history.
 * New messages travel over the WebSocket instead (state/messenger.ts).
 */
import type { Key } from "./i18n";

export interface User {
  id: number;
  username: string;
  displayName: string;
}

export interface Member {
  userId: number;
  username: string;
  displayName: string;
  role: "OWNER" | "ADMIN" | "MEMBER";
  /** Highest message id this member's phone confirmed (for "Delivered" after a reload). */
  lastDeliveredMessageId?: number;
}

export interface ApiMessage {
  id: number;
  conversationId: number;
  senderId: number;
  content: string;
  clientMessageId: string | null;
  createdAt: string;
}

export interface Conversation {
  id: number;
  type: "DIRECT" | "GROUP";
  name: string | null;
  members: Member[];
  lastMessageAt: string | null;
  createdAt: string;
  lastMessage?: ApiMessage | null;
  unreadCount?: number;
}

export interface GroupListing {
  id: number;
  name: string;
  memberCount: number;
  isMember: boolean;
}

export interface Session {
  token: string;
  user: User;
}

/** An API failure, with the words to show for it. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** i18n key of the plain-words message. */
    readonly words: Key,
    /** Field names the server said are wrong (register / login forms). */
    readonly fields: string[] = [],
  ) {
    super(code);
    this.name = "ApiError";
  }
}

/** Turns the server's status and code into one plain sentence (an i18n key). */
export function wordsFor(status: number, code: string): Key {
  if (status === 0) return "errNetwork";
  if (code === "INVALID_CREDENTIALS") return "errWrongLogin";
  if (code === "USERNAME_TAKEN") return "errUsernameTaken";
  if (status === 400) return "errInvalidInput";
  if (code === "NOT_A_MEMBER") return "errNotMember";
  if (status === 403) return "errForbidden";
  if (status === 404) return "errNotFound";
  if (status === 401) return "sessionExpired";
  return "errServer";
}

let onUnauthorized: () => void = () => {};
/** Called when the server no longer accepts the login token (it expired): the app returns to the login screen. */
export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

async function request<T>(method: string, path: string, token: string | undefined, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "NETWORK", "errNetwork");
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = (json as { error?: { code?: string; details?: { path?: (string | number)[] }[] } }).error ?? {};
    const code = error.code ?? "UNKNOWN";
    const fields = (error.details ?? []).map((d) => String(d.path?.[0] ?? "")).filter(Boolean);
    if (res.status === 401 && token) onUnauthorized();
    throw new ApiError(res.status, code, wordsFor(res.status, code), fields);
  }
  return json as T;
}

export const api = {
  register: (username: string, password: string, displayName?: string) =>
    request<Session>("POST", "/auth/register", undefined, { username, password, ...(displayName ? { displayName } : {}) }),
  login: (username: string, password: string) => request<Session>("POST", "/auth/login", undefined, { username, password }),

  conversations: (token: string) => request<{ conversations: Conversation[] }>("GET", "/conversations", token).then((r) => r.conversations),
  conversation: (token: string, id: number) => request<{ conversation: Conversation }>("GET", `/conversations/${id}`, token).then((r) => r.conversation),
  openDirect: (token: string, userId: number) =>
    request<{ conversation: Conversation }>("POST", "/conversations/direct", token, { userId }).then((r) => r.conversation),
  messages: (token: string, id: number, before?: number) =>
    request<{ messages: ApiMessage[]; hasMore: boolean }>("GET", `/conversations/${id}/messages?limit=50${before ? `&before=${before}` : ""}`, token),
  markRead: (token: string, id: number, messageId: number) => request<void>("POST", `/conversations/${id}/read`, token, { messageId }),

  users: (token: string, search: string) =>
    request<{ users: User[] }>("GET", `/users?search=${encodeURIComponent(search)}`, token).then((r) => r.users),

  createGroup: (token: string, name: string, memberIds: number[]) =>
    request<{ conversation: Conversation }>("POST", "/groups", token, { name, memberIds }).then((r) => r.conversation),
  groups: (token: string, search: string) =>
    request<{ groups: GroupListing[] }>("GET", `/groups?search=${encodeURIComponent(search)}`, token).then((r) => r.groups),
  joinGroup: (token: string, id: number) => request<{ conversation: Conversation }>("POST", `/groups/${id}/join`, token).then((r) => r.conversation),
  leaveGroup: (token: string, id: number) => request<{ deleted: boolean }>("POST", `/groups/${id}/leave`, token),
  addMembers: (token: string, id: number, userIds: number[]) =>
    request<{ conversation: Conversation }>("POST", `/groups/${id}/members`, token, { userIds }).then((r) => r.conversation),
};
