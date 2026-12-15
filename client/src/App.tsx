import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChatInfoSheet } from "./components/ChatInfoSheet";
import { ChatList } from "./components/ChatList";
import { ChatView } from "./components/ChatView";
import { LangCtx, useLang as useLangLocal } from "./components/context";
import { Icon } from "./components/Icon";
import { Login } from "./components/Login";
import { NewChatSheet } from "./components/NewChatSheet";
import { SettingsSheet } from "./components/SettingsSheet";
import { setUnauthorizedHandler, type Session } from "./lib/api";
import { tabTitle, totalUnread } from "./lib/brand";
import { t as translate, type Key, type Lang } from "./lib/i18n";
import { clearSession, loadLang, loadProtocol, loadSession, saveLang, saveProtocol, saveSession } from "./lib/session";
import { Messenger } from "./state/messenger";

/** The open chat comes from the address (#/chat/7), so links and the Back button work. */
function useChatRoute(): [number | undefined, (id?: number) => void] {
  const read = () => {
    const match = /^#\/chat\/(\d+)$/.exec(location.hash);
    return match ? Number(match[1]) : undefined;
  };
  const [id, setId] = useState(read);
  useEffect(() => {
    const onHash = () => setId(read());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((next?: number) => {
    location.hash = next === undefined ? "#/" : `#/chat/${next}`;
  }, []);
  return [id, go];
}

export function App() {
  const [lang, setLangState] = useState<Lang>(loadLang);
  const [session, setSession] = useState<Session | undefined>(loadSession);
  const [notice, setNotice] = useState<Key>();

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
    document.title = translate(lang, "appName");
  }, [lang]);

  const langCtx = useMemo(
    () => ({
      lang,
      setLang: (l: Lang) => {
        saveLang(l);
        setLangState(l);
      },
      t: (key: Key, vars?: Record<string, string | number>) => translate(lang, key, vars),
    }),
    [lang],
  );

  const logout = useCallback((reason?: Key) => {
    clearSession();
    setSession(undefined);
    setNotice(reason);
  }, []);

  useEffect(() => setUnauthorizedHandler(() => logout("sessionExpired")), [logout]);

  return (
    <LangCtx.Provider value={langCtx}>
      {session ? (
        <Chat key={session.user.id} session={session} onLogout={logout} />
      ) : (
        <Login
          notice={notice}
          onLogin={(s) => {
            saveSession(s);
            setNotice(undefined);
            setSession(s);
          }}
        />
      )}
    </LangCtx.Provider>
  );
}

type Sheet = "new" | "settings" | "info" | undefined;

function Chat({ session, onLogout }: { session: Session; onLogout: (reason?: Key) => void }) {
  const [messenger, setMessenger] = useState<Messenger>();

  useEffect(() => {
    const m = new Messenger(session, loadProtocol(), () => onLogout("sessionExpired"));
    setMessenger(m);
    return () => m.close();
  }, [session, onLogout]);

  if (!messenger) return null;
  return <ChatScreens messenger={messenger} session={session} onLogout={onLogout} />;
}

function ChatScreens({ messenger, session, onLogout }: { messenger: Messenger; session: Session; onLogout: (reason?: Key) => void }) {
  const state = useSyncExternalStore(messenger.subscribe, messenger.getState);
  const [chatId, go] = useChatRoute();
  const [sheet, setSheet] = useState<Sheet>();
  const conversation = chatId !== undefined ? state.conversations.find((c) => c.id === chatId) : undefined;
  const { t, lang } = useLangLocal();

  // The tab reads "(3) You just got a Pulse!" while messages are unread, "Pulse" otherwise.
  const unread = totalUnread(state.conversations);
  useEffect(() => {
    document.title = tabTitle(lang, unread);
    return () => void (document.title = tabTitle(lang, 0));
  }, [lang, unread]);

  // Depends on whether the chat exists, not on its object: opening it marks it read,
  // which makes a new object, and depending on that would open it again forever.
  const chatExists = conversation !== undefined;
  useEffect(() => {
    void messenger.open(chatExists ? chatId : undefined);
  }, [messenger, chatId, chatExists]);

  // A chat picked from a sheet puts the cursor straight in its message box.
  const focusComposer = useRef(false);
  const openChat = (id: number) => {
    focusComposer.current = true;
    setSheet(undefined);
    go(id);
  };

  return (
    <div className="app" data-chat-open={chatId !== undefined}>
      <ChatList
        state={state}
        me={messenger.me}
        openId={chatId}
        onNewChat={() => setSheet("new")}
        onSettings={() => setSheet("settings")}
        onRetry={() => void messenger.refreshConversations()}
      />

      {conversation ? (
        <ChatView messenger={messenger} state={state} conversation={conversation} focusComposer={focusComposer} onBack={() => go(undefined)} onInfo={() => setSheet("info")} />
      ) : (
        <section className="pane chat-pane glass" aria-label={t("chats")}>
          <div className="empty">
            <Icon name="chat" className="art" />
            {chatId !== undefined && state.listLoaded ? (
              <>
                <h2>{t("errNotFound")}</h2>
                <button type="button" className="btn btn-ghost" onClick={() => go(undefined)}>
                  <Icon name="back" flip />
                  {t("back")}
                </button>
              </>
            ) : (
              <p>{t("pickChat")}</p>
            )}
          </div>
        </section>
      )}

      {sheet === "new" && <NewChatSheet messenger={messenger} onClose={() => setSheet(undefined)} onOpen={openChat} />}
      {sheet === "info" && conversation && (
        <ChatInfoSheet
          messenger={messenger}
          conversation={conversation}
          onClose={() => setSheet(undefined)}
          onLeft={() => {
            setSheet(undefined);
            go(undefined);
          }}
        />
      )}
      {sheet === "settings" && (
        <SettingsSheet
          user={session.user}
          state={state}
          onProtocol={(p) => {
            saveProtocol(p);
            messenger.setProtocol(p);
          }}
          onLogout={() => onLogout()}
          onClose={() => setSheet(undefined)}
        />
      )}
    </div>
  );
}

