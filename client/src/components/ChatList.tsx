import { previewText, titleOf } from "../lib/chatList";
import { formatListTime, formatNumber } from "../lib/i18n";
import type { MessengerState } from "../state/messenger";
import { Avatar } from "./Avatar";
import { ConnectionChip, OfflineBanner } from "./ConnectionStatus";
import { useLang } from "./context";
import { Icon } from "./Icon";

export function ChatList({
  state,
  me,
  openId,
  onNewChat,
  onSettings,
  onRetry,
}: {
  state: MessengerState;
  me: number;
  openId?: number;
  onNewChat: () => void;
  onSettings: () => void;
  onRetry: () => void;
}) {
  const { t, lang } = useLang();
  const { conversations, listLoaded, listError } = state;

  return (
    <aside className="pane list-pane glass" aria-label={t("chats")}>
      <header className="pane-header">
        <div className="header-titles">
          <h1>{t("chats")}</h1>
        </div>
        <ConnectionChip status={state.status} />
        <button type="button" className="icon-btn" onClick={onSettings} aria-label={t("settings")}>
          <Icon name="gear" />
        </button>
      </header>
      <OfflineBanner status={state.status} pending={state.pendingCount} />

      <div className="list-actions">
        <button type="button" className="btn btn-primary" onClick={onNewChat}>
          <Icon name="plus" />
          {t("newChat")}
        </button>
      </div>

      {listError && (
        <div className="alert" role="alert" style={{ margin: "0 12px" }}>
          <Icon name="alert" />
          <span>
            {t(listError)}{" "}
            <button type="button" className="btn btn-ghost btn-small" onClick={onRetry}>
              {t("tryAgain")}
            </button>
          </span>
        </div>
      )}

      {listLoaded && conversations.length === 0 && !listError ? (
        <div className="empty">
          <Icon name="chat" className="art" />
          <h2>{t("noChatsTitle")}</h2>
          <p>{t("noChatsBody")}</p>
        </div>
      ) : (
        <ul className="chat-list no-scrollbar">
          {conversations.map((c) => {
            const title = titleOf(c, me);
            const last = c.lastMessage;
            const unread = c.unreadCount ?? 0;
            const preview = last ? `${last.senderId === me ? `${t("you")}: ` : ""}${previewText(last.content)}` : t("noMessagesYet");
            const time = last ? Date.parse(last.createdAt) : undefined;
            return (
              <li key={c.id}>
                <a className="chat-row" href={`#/chat/${c.id}`} aria-current={c.id === openId ? "page" : undefined} data-unread={unread > 0}>
                  <Avatar id={c.id} name={title} group={c.type === "GROUP"} />
                  <span className="chat-row-main">
                    <span className="chat-row-top">
                      <span className="chat-row-name">
                        <bdi>{title}</bdi>
                        {c.type === "GROUP" && <span className="sr-only"> ({t("group")})</span>}
                      </span>
                      {time !== undefined && <span className="chat-row-time">{formatListTime(time, lang)}</span>}
                    </span>
                    <span className="chat-row-bottom">
                      <span className="chat-row-preview">
                        <bdi>{preview}</bdi>
                      </span>
                      {unread > 0 && (
                        <span className="badge">
                          <span aria-hidden="true">{formatNumber(unread, lang)}</span>
                          <span className="sr-only">{t("unread", { count: unread })}</span>
                        </span>
                      )}
                    </span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
