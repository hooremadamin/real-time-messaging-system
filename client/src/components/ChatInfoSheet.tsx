import { useEffect, useState } from "react";
import { ApiError, type Conversation, type User } from "../lib/api";
import { otherMember, titleOf } from "../lib/chatList";
import type { Key } from "../lib/i18n";
import type { Messenger } from "../state/messenger";
import { Avatar } from "./Avatar";
import { useLang } from "./context";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";

export function ChatInfoSheet({
  messenger,
  conversation,
  onClose,
  onLeft,
}: {
  messenger: Messenger;
  conversation: Conversation;
  onClose: () => void;
  onLeft: () => void;
}) {
  const { t } = useLang();
  const me = messenger.me;
  const title = titleOf(conversation, me);

  if (conversation.type === "DIRECT") {
    const other = otherMember(conversation, me);
    return (
      <Sheet title={t("chatInfo")} onClose={onClose}>
        <div className="pick-row">
          <Avatar id={conversation.id} name={title} />
          <span className="who">
            <b>{t("directWith", { name: title })}</b>
            {other && <span dir="ltr">@{other.username}</span>}
          </span>
        </div>
        <p className="note">{t("directExplain")}</p>
      </Sheet>
    );
  }
  return <GroupInfo messenger={messenger} conversation={conversation} onClose={onClose} onLeft={onLeft} />;
}

function GroupInfo({ messenger, conversation, onClose, onLeft }: { messenger: Messenger; conversation: Conversation; onClose: () => void; onLeft: () => void }) {
  const { t } = useLang();
  const me = messenger.me;
  const myRole = conversation.members.find((m) => m.userId === me)?.role;
  const canAdd = myRole === "OWNER" || myRole === "ADMIN";
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [error, setError] = useState<Key>();
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<User[]>([]);

  const roleWord = (role: string) => t(role === "OWNER" ? "owner" : role === "ADMIN" ? "admin" : "member");

  useEffect(() => {
    if (!canAdd) return;
    let alive = true;
    const timer = setTimeout(() => {
      messenger
        .searchUsers(query.trim())
        .then((users) => alive && setPeople(users.filter((u) => !conversation.members.some((m) => m.userId === u.id))))
        .catch(() => {});
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, canAdd, messenger, conversation.members]);

  const run = async (action: () => Promise<void>) => {
    setError(undefined);
    try {
      await action();
    } catch (e) {
      setError(e instanceof ApiError ? e.words : "errServer");
    }
  };

  return (
    <Sheet title={conversation.name ?? t("group")} onClose={onClose}>
      <p className="note">
        {t("members", { count: conversation.members.length })}. {t("groupExplain")}
      </p>
      {error && (
        <div className="alert" role="alert">
          <Icon name="alert" />
          <span>{t(error)}</span>
        </div>
      )}
      <ul className="pick-list">
        {conversation.members.map((m) => (
          <li key={m.userId} className="pick-row">
            <Avatar id={m.userId + 1000} name={m.displayName || m.username} small />
            <span className="who">
              <b>
                {m.displayName || m.username}
                {m.userId === me && ` (${t("you")})`}
              </b>
              <span dir="ltr">@{m.username}</span>
            </span>
            {m.role !== "MEMBER" && <span className="role">{roleWord(m.role)}</span>}
          </li>
        ))}
      </ul>

      <div className="section">
        <h3>{t("addPeople")}</h3>
        {canAdd ? (
          <>
            <div className="field">
              <label className="sr-only" htmlFor="add-search">
                {t("searchPeople")}
              </label>
              <input id="add-search" className="input" type="search" placeholder={t("searchPeople")} value={query} onChange={(e) => setQuery(e.target.value)} dir="auto" />
            </div>
            <ul className="pick-list">
              {people.slice(0, 20).map((u) => (
                <li key={u.id} className="pick-row">
                  <Avatar id={u.id + 1000} name={u.displayName || u.username} small />
                  <span className="who">
                    <b><bdi>{u.displayName || u.username}</bdi></b>
                    <span dir="ltr">@{u.username}</span>
                  </span>
                  <button type="button" className="btn btn-primary btn-small" onClick={() => void run(() => messenger.addMembers(conversation.id, [u.id]))}>
                    <Icon name="plus" />
                    {t("add")}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="note">{t("onlyAdminsAdd")}</p>
        )}
      </div>

      <div className="section">
        {confirmLeave ? (
          <div className="alert" role="alertdialog" aria-label={t("leaveGroup")}>
            <span style={{ flex: 1 }}>{t("leaveConfirm")}</span>
            <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-danger btn-small"
                autoFocus
                onClick={() =>
                  void run(async () => {
                    await messenger.leaveGroup(conversation.id);
                    onLeft();
                  })
                }
              >
                {t("leaveGroup")}
              </button>
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirmLeave(false)}>
                {t("close")}
              </button>
            </span>
          </div>
        ) : (
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmLeave(true)}>
            <Icon name="leave" flip />
            {t("leaveGroup")}
          </button>
        )}
      </div>
    </Sheet>
  );
}
