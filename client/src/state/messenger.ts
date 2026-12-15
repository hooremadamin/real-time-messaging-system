/**
 * Everything the chat screens show, in one place. Holds the WebSocket client
 * (Person 2's ChatClient: send, ack, retry, sync, receipts) and calls Person 4's
 * API for the rest. Screens read `state` and call the methods; they never talk
 * to the network themselves.
 */
import { ChatClient, type ConnectionStatus, type IncomingMessage } from "../../../protocol/src/client";
import { ProtocolError, type ProtocolName } from "../../../protocol/src/message";
import { api, ApiError, type Conversation, type Session } from "../lib/api";
import { fromApiMessage, sortConversations, withLastMessage } from "../lib/chatList";
import type { Key } from "../lib/i18n";
import { confirmMessage, firstSeq, lastSeq, mergeMessages, recordDelivered, removeMessage, setLocalState, type UiMessage } from "../lib/thread";

export interface Thread {
  messages: UiMessage[];
  /** History from the server has been loaded once. */
  loaded: boolean;
  loading: boolean;
  /** Older messages exist on the server. */
  hasMore: boolean;
  error?: Key;
}

export interface MessengerState {
  conversations: Conversation[];
  listLoaded: boolean;
  listError?: Key;
  threads: Record<number, Thread>;
  /** Per chat: for each member, the highest message their phone confirmed. */
  delivered: Record<number, Record<number, number>>;
  status: ConnectionStatus;
  /** Last measured round trip to the server (ping -> pong), ms. */
  rtt?: number;
  protocol: ProtocolName;
  /** Messages typed on this phone and not stored on the server yet. */
  pendingCount: number;
}

const emptyThread: Thread = { messages: [], loaded: false, loading: false, hasMore: false };

/** The WebSocket lives at /ws on the same address the app was opened from. */
export const socketUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;

export class Messenger {
  state: MessengerState;
  private readonly client: ChatClient;
  private readonly listeners = new Set<() => void>();
  private readonly token: string;
  readonly me: number;
  /** The chat on screen, if any: its new messages count as read. */
  private openId?: number;
  private readTimer?: ReturnType<typeof setTimeout>;
  private refreshTimer?: ReturnType<typeof setInterval>;
  private readonly onVisible = () => {
    if (document.visibilityState === "visible") {
      void this.refreshConversations();
      if (this.openId) this.scheduleRead(this.openId);
    }
  };

  constructor(
    session: Session,
    protocol: ProtocolName,
    /** The server stopped accepting this login: back to the login screen. */
    private readonly onExpired: () => void,
  ) {
    this.token = session.token;
    this.me = session.user.id;
    this.client = new ChatClient({ url: socketUrl(), token: session.token, protocol, storageKey: `chat:${session.user.id}` });
    this.state = { conversations: [], listLoaded: false, threads: {}, delivered: {}, status: "connecting", protocol, pendingCount: 0 };

    // Messages typed earlier and not stored yet (the app was closed, or offline).
    for (const p of this.client.pending()) {
      this.upsert(p.conversationId, [{ key: p.id, conversationId: p.conversationId, from: this.me, text: p.text, ts: p.ts, local: p.status }]);
    }
    this.countPending();

    this.client.on("status", (status) => {
      this.set({ status });
      if (status === "online") void this.refreshConversations(); // chats created while away
    });
    this.client.on("message", (m) => this.onIncoming(m));
    this.client.on("sent", ({ id, seq }) => this.onSent(id, seq));
    this.client.on("failed", ({ id }) => this.onFailed(id));
    this.client.on("delivered", ({ conversationId, seq, by }) => {
      const marks = recordDelivered(this.state.delivered[conversationId] ?? {}, by, seq);
      this.set({ delivered: { ...this.state.delivered, [conversationId]: marks } });
    });
    this.client.on("rtt", ({ ms }) => this.set({ rtt: Math.round(ms) }));
    this.client.on("error", ({ code }) => {
      if (code === "UNAUTHORIZED") this.onExpired();
    });

    this.client.connect();
    void this.refreshConversations();
    document.addEventListener("visibilitychange", this.onVisible);
    // Chats and groups other people create or add you to reach this list
    // within 20 s, even before their first message arrives.
    this.refreshTimer = setInterval(() => {
      if (document.visibilityState === "visible") void this.refreshConversations();
    }, 20_000);
  }

  // ------------------------------------------------------------ subscribe

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  getState = () => this.state;

  private set(patch: Partial<MessengerState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  close() {
    clearTimeout(this.readTimer);
    clearInterval(this.refreshTimer);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.client.close();
  }

  // ------------------------------------------------------------ chats

  async refreshConversations(): Promise<void> {
    try {
      const list = await api.conversations(this.token);
      const delivered = { ...this.state.delivered };
      for (const c of list) {
        let marks = delivered[c.id] ?? {};
        for (const m of c.members) marks = recordDelivered(marks, m.userId, m.lastDeliveredMessageId ?? 0);
        delivered[c.id] = marks;
      }
      // Keep previews of messages this phone has that the list does not know yet.
      const merged = list.map((c) => {
        const local = this.state.threads[c.id]?.messages.at(-1);
        const withLocal = local ? withLastMessage(c, local) : c;
        return c.id === this.openId ? { ...withLocal, unreadCount: 0 } : withLocal;
      });
      this.set({ conversations: sortConversations(merged), delivered, listLoaded: true, listError: undefined });
    } catch (error) {
      this.set({ listLoaded: true, listError: error instanceof ApiError ? error.words : "errServer" });
    }
  }

  conversation(id: number): Conversation | undefined {
    return this.state.conversations.find((c) => c.id === id);
  }

  /** The chat now on screen (or none): loads its history and marks it read. */
  async open(id: number | undefined): Promise<void> {
    this.openId = id;
    if (id === undefined) return;
    if (this.conversation(id)?.unreadCount) this.patchConversation(id, (c) => ({ ...c, unreadCount: 0 }));
    const thread = this.state.threads[id];
    if (!thread?.loaded && !thread?.loading) await this.loadHistory(id);
    this.scheduleRead(id, 0);
  }

  async loadHistory(id: number, older = false): Promise<void> {
    const thread = this.state.threads[id] ?? emptyThread;
    this.setThread(id, { ...thread, loading: true, error: undefined });
    try {
      const before = older ? firstSeq(thread.messages) : undefined;
      const page = await api.messages(this.token, id, before);
      const current = this.state.threads[id] ?? emptyThread;
      this.setThread(id, {
        messages: mergeMessages(current.messages, page.messages.map(fromApiMessage)),
        loaded: true,
        loading: false,
        hasMore: older || !current.loaded ? page.hasMore : current.hasMore,
      });
    } catch (error) {
      const current = this.state.threads[id] ?? emptyThread;
      this.setThread(id, { ...current, loading: false, error: error instanceof ApiError ? error.words : "errServer" });
    }
  }

  // ------------------------------------------------------------ sending

  /** Queues a message; the client sends it now or when back online. */
  send(conversationId: number, text: string): void {
    let key: string;
    try {
      key = this.client.send(conversationId, text);
    } catch (error) {
      if (error instanceof ProtocolError) return; // the composer already stops invalid text
      throw error;
    }
    this.upsert(conversationId, [{ key, conversationId, from: this.me, text, ts: Date.now(), local: "sending" }]);
    this.countPending();
  }

  retry(conversationId: number, key: string) {
    this.client.retry(key);
    this.updateThread(conversationId, (msgs) => setLocalState(msgs, key, "sending"));
  }

  discard(conversationId: number, key: string) {
    this.client.discard(key);
    this.updateThread(conversationId, (msgs) => removeMessage(msgs, key));
    this.countPending();
  }

  setProtocol(protocol: ProtocolName) {
    this.client.setProtocol(protocol);
    this.set({ protocol, rtt: undefined });
  }

  // ------------------------------------------------------------ people and groups

  async openDirect(userId: number): Promise<number> {
    const c = await api.openDirect(this.token, userId);
    this.addConversation(c);
    return c.id;
  }

  async createGroup(name: string, memberIds: number[]): Promise<number> {
    const c = await api.createGroup(this.token, name, memberIds);
    this.addConversation(c);
    return c.id;
  }

  async joinGroup(id: number): Promise<number> {
    const c = await api.joinGroup(this.token, id);
    this.addConversation(c);
    return c.id;
  }

  async leaveGroup(id: number): Promise<void> {
    await api.leaveGroup(this.token, id);
    this.set({ conversations: this.state.conversations.filter((c) => c.id !== id) });
  }

  async addMembers(id: number, userIds: number[]): Promise<void> {
    const c = await api.addMembers(this.token, id, userIds);
    this.patchConversation(id, (old) => ({ ...old, members: c.members }));
  }

  searchUsers = (search: string) => api.users(this.token, search);
  searchGroups = (search: string) => api.groups(this.token, search);

  // ------------------------------------------------------------ events from the socket

  private onIncoming(m: IncomingMessage) {
    const ui: UiMessage = { key: m.id, seq: m.seq, conversationId: m.conversationId, from: m.from, text: m.text, ts: m.ts };
    this.upsert(m.conversationId, [ui]);
    if (!this.conversation(m.conversationId)) {
      void this.refreshConversations(); // a chat this phone has not seen yet (someone just started it)
      return;
    }
    if (m.from === this.me) return; // from this user's other device
    const reading = this.openId === m.conversationId && document.visibilityState === "visible";
    if (reading) this.scheduleRead(m.conversationId);
    else this.patchConversation(m.conversationId, (c) => ({ ...c, unreadCount: (c.unreadCount ?? 0) + 1 }));
  }

  private onSent(key: string, seq: number) {
    const id = this.conversationOfKey(key);
    if (id === undefined) return;
    this.updateThread(id, (msgs) => confirmMessage(msgs, key, seq));
    this.countPending();
  }

  private onFailed(key: string) {
    const id = this.conversationOfKey(key);
    if (id !== undefined) this.updateThread(id, (msgs) => setLocalState(msgs, key, "failed"));
  }

  // ------------------------------------------------------------ helpers

  private scheduleRead(id: number, delay = 400) {
    clearTimeout(this.readTimer);
    this.readTimer = setTimeout(() => {
      const last = lastSeq(this.state.threads[id]?.messages ?? []);
      if (last > 0 && this.openId === id) api.markRead(this.token, id, last).catch(() => {});
    }, delay);
  }

  private conversationOfKey(key: string): number | undefined {
    for (const [id, thread] of Object.entries(this.state.threads)) {
      if (thread.messages.some((m) => m.key === key)) return Number(id);
    }
    return undefined;
  }

  private countPending() {
    this.set({ pendingCount: this.client.pending().filter((p) => p.status === "sending").length });
  }

  private upsert(id: number, messages: UiMessage[]) {
    this.updateThread(id, (current) => mergeMessages(current, messages));
  }

  private updateThread(id: number, change: (messages: UiMessage[]) => UiMessage[]) {
    const thread = this.state.threads[id] ?? emptyThread;
    const messages = change(thread.messages);
    this.setThread(id, { ...thread, messages });
    const last = messages.at(-1);
    if (last) this.patchConversation(id, (c) => withLastMessage(c, last), true);
  }

  private setThread(id: number, thread: Thread) {
    this.set({ threads: { ...this.state.threads, [id]: thread } });
  }

  private patchConversation(id: number, change: (c: Conversation) => Conversation, resort = false) {
    let changed = false;
    const list = this.state.conversations.map((c) => {
      if (c.id !== id) return c;
      const next = change(c);
      if (next !== c) changed = true;
      return next;
    });
    if (changed) this.set({ conversations: resort ? sortConversations(list) : list });
  }

  private addConversation(c: Conversation) {
    const others = this.state.conversations.filter((x) => x.id !== c.id);
    this.set({ conversations: sortConversations([{ ...c, unreadCount: 0 }, ...others]) });
  }
}
