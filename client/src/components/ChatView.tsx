import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { MAX_TEXT_LENGTH } from "../../../protocol/src/message";
import type { Conversation } from "../lib/api";
import { otherMember, titleOf } from "../lib/chatList";
import { formatDay, formatTime } from "../lib/i18n";
import { deliveryOf, withDayHeadings, type Delivery, type UiMessage } from "../lib/thread";
import type { Messenger, MessengerState } from "../state/messenger";
import { Avatar } from "./Avatar";
import { OfflineBanner } from "./ConnectionStatus";
import { useLang } from "./context";
import { Icon, type IconName } from "./Icon";

/** How close to the bottom (px) still counts as "reading the newest messages". */
const NEAR_BOTTOM = 120;

export function ChatView({
  messenger,
  state,
  conversation,
  focusComposer,
  onBack,
  onInfo,
}: {
  messenger: Messenger;
  state: MessengerState;
  conversation: Conversation;
  focusComposer: RefObject<boolean>;
  onBack: () => void;
  onInfo: () => void;
}) {
  const { t, lang } = useLang();
  const me = messenger.me;
  const id = conversation.id;
  const thread = state.threads[id];
  const messages = thread?.messages ?? [];
  const items = useMemo(() => withDayHeadings(messages), [messages]);
  const memberIds = useMemo(() => conversation.members.map((m) => m.userId), [conversation.members]);
  const names = useMemo(() => new Map(conversation.members.map((m) => [m.userId, m.displayName || m.username])), [conversation.members]);
  const delivered = state.delivered[id] ?? {};
  const isGroup = conversation.type === "GROUP";
  const title = titleOf(conversation, me);
  const other = otherMember(conversation, me);

  // The newest of my stored-or-sending messages shows its status in words; older ones show the icon only.
  const lastMineKey = useMemo(() => [...messages].reverse().find((m) => m.from === me)?.key, [messages, me]);

  // ---------------------------------------------------------------- scrolling
  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const restoreFrom = useRef<number | undefined>(undefined);
  const [unseenBelow, setUnseenBelow] = useState(false);
  const lastKey = messages.at(-1)?.key;

  const scrollToBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setUnseenBelow(false);
  };

  useLayoutEffect(() => {
    atBottom.current = true;
    scrollToBottom();
  }, [id]);

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    if (restoreFrom.current !== undefined) {
      // Older messages were added above: keep what the person was reading in place.
      el.scrollTop = el.scrollHeight - restoreFrom.current;
      restoreFrom.current = undefined;
      return;
    }
    const mine = messages.at(-1)?.from === me;
    if (atBottom.current || mine) scrollToBottom();
    else if (lastKey) setUnseenBelow(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastKey, messages.length]);

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    if (atBottom.current) setUnseenBelow(false);
  };

  const loadEarlier = () => {
    const el = listRef.current;
    if (el) restoreFrom.current = el.scrollHeight - el.scrollTop;
    void messenger.loadHistory(id, true);
  };

  const subtitle = isGroup ? t("members", { count: conversation.members.length }) : other ? `@${other.username}` : "";

  return (
    <section className="pane chat-pane" aria-labelledby="chat-title">
      <header className="pane-header chat-header glass">
        <button type="button" className="icon-btn back-btn" onClick={onBack} aria-label={t("back")}>
          <Icon name="back" flip />
        </button>
        <Avatar id={id} name={title} group={isGroup} small />
        <div className="header-titles">
          <h2 id="chat-title">
            <bdi>{title}</bdi>
          </h2>
          <div className="header-sub">
            <bdi>{subtitle}</bdi>
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onInfo} aria-label={t("chatInfo")}>
          <Icon name="info" />
        </button>
      </header>

      <div className="thread" ref={listRef} onScroll={onScroll} role="log" aria-live="polite" aria-relevant="additions" aria-label={title}>
        <OfflineBanner status={state.status} pending={state.pendingCount} />
        {thread?.hasMore && (
          <div className="thread-top">
            <button type="button" className="btn btn-ghost-ink btn-small" onClick={loadEarlier} disabled={thread.loading}>
              {thread.loading ? t("loadingEarlier") : t("loadEarlier")}
            </button>
          </div>
        )}
        {thread?.error && (
          <div className="thread-top">
            <span className="note" style={{ color: "var(--danger)" }}>
              {t(thread.error)}{" "}
            </span>
            <button type="button" className="btn btn-ghost-ink btn-small" onClick={() => void messenger.loadHistory(id)}>
              {t("tryAgain")}
            </button>
          </div>
        )}
        {thread?.loaded && messages.length === 0 && <p className="empty" style={{ color: "var(--ink-muted)" }}>{t("sayHello")}</p>}

        {items.map((item) =>
          item.kind === "day" ? (
            <div key={item.key} className="day" role="separator">
              {formatDay(item.ts, lang)}
            </div>
          ) : (
            <MessageBubble
              key={item.key}
              message={item.message}
              first={item.firstOfRun}
              mine={item.message.from === me}
              sender={isGroup && item.message.from !== me && item.firstOfRun ? (names.get(item.message.from) ?? `#${item.message.from}`) : undefined}
              delivery={deliveryOf(item.message, me, memberIds, delivered)}
              showWords={item.message.key === lastMineKey}
              onRetry={() => messenger.retry(id, item.message.key)}
              onRemove={() => messenger.discard(id, item.message.key)}
            />
          ),
        )}
      </div>

      {unseenBelow && (
        <button type="button" className="btn btn-primary btn-small jump" onClick={scrollToBottom}>
          <Icon name="down" />
          {t("newMessages")}
        </button>
      )}

      <Composer key={id} focusRequest={focusComposer} onSend={(text) => messenger.send(id, text)} />
    </section>
  );
}

const deliveryIcon: Record<Delivery["state"], IconName> = {
  sending: "clock",
  failed: "alert",
  sent: "check",
  partly: "checks",
  delivered: "checks",
};

function MessageBubble({
  message,
  first,
  mine,
  sender,
  delivery,
  showWords,
  onRetry,
  onRemove,
}: {
  message: UiMessage;
  first: boolean;
  mine: boolean;
  sender?: string;
  delivery?: Delivery;
  showWords: boolean;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const { t, lang } = useLang();
  const words = delivery
    ? delivery.state === "partly"
      ? t("deliveredPartly", { done: delivery.done, total: delivery.total })
      : t(delivery.state === "failed" ? "notSent" : delivery.state)
    : "";
  // Words always for "sending" and "failed" (the person may need to act); for the rest only on the newest message.
  const wordsVisible = delivery && (showWords || delivery.state === "failed" || delivery.state === "sending");

  return (
    <div className={`msg${mine ? " mine" : ""}`} data-first={first} data-state={delivery?.state}>
      {sender && (
        <span className="msg-sender">
          <bdi>{sender}</bdi>
        </span>
      )}
      <div className="bubble" dir="auto">
        {message.text}
      </div>
      <div className="msg-meta" data-state={delivery?.state}>
        <time dateTime={new Date(message.ts).toISOString()}>{formatTime(message.ts, lang)}</time>
        {delivery && (
          <>
            <Icon name={deliveryIcon[delivery.state]} />
            {wordsVisible ? <span>{words}</span> : <span className="sr-only">{words}</span>}
          </>
        )}
      </div>
      {delivery?.state === "failed" && (
        <div className="msg-actions">
          <button type="button" className="btn btn-danger btn-small" onClick={onRetry}>
            <Icon name="retry" />
            {t("retry")}
          </button>
          <button type="button" className="btn btn-ghost-ink btn-small" onClick={onRemove}>
            <Icon name="trash" />
            {t("remove")}
          </button>
        </div>
      )}
    </div>
  );
}

function Composer({ onSend, focusRequest }: { onSend: (text: string) => void; focusRequest: RefObject<boolean> }) {
  const { t } = useLang();
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const tooLong = text.length > MAX_TEXT_LENGTH;
  const canSend = text.trim().length > 0 && !tooLong;

  useEffect(() => {
    if (!focusRequest.current) return;
    focusRequest.current = false;
    ref.current?.focus();
  }, [focusRequest]);

  // Grow with the text, up to the CSS max-height.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);

  const send = () => {
    if (!canSend) return;
    onSend(text);
    setText("");
    ref.current?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <>
      {tooLong && (
        <div className="composer-note glass" data-error="true" role="alert">
          {t("tooLong", { count: text.length, max: MAX_TEXT_LENGTH })}
        </div>
      )}
      <form
        className="composer glass"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <label htmlFor="composer" className="sr-only">
          {t("writeMessage")}
        </label>
        <textarea
          id="composer"
          ref={ref}
          rows={1}
          dir="auto"
          placeholder={t("writeMessage")}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          aria-invalid={tooLong}
          aria-describedby="composer-hint"
          enterKeyHint="send"
        />
        <span id="composer-hint" className="sr-only">
          {t("sendHint")}
        </span>
        <button type="submit" className="btn btn-primary send" disabled={!canSend} aria-label={t("send")}>
          <Icon name="send" flip />
        </button>
      </form>
    </>
  );
}
