import { useEffect, useState, type FormEvent } from "react";
import { ApiError, type GroupListing, type User } from "../lib/api";
import type { Key } from "../lib/i18n";
import type { Messenger } from "../state/messenger";
import { Avatar } from "./Avatar";
import { useLang } from "./context";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";
import { Tabs } from "./Tabs";

type Mode = "person" | "group" | "join";

/** Runs a search as the person types (after a short pause), and keeps the last result. */
function useSearch<T>(search: (q: string) => Promise<T[]>, query: string) {
  const [results, setResults] = useState<T[] | undefined>();
  const [error, setError] = useState<Key>();
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      search(query.trim())
        .then((r) => alive && (setResults(r), setError(undefined)))
        .catch((e) => alive && setError(e instanceof ApiError ? e.words : "errServer"));
    }, 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, search]);
  return { results, error };
}

export function NewChatSheet({ messenger, onClose, onOpen }: { messenger: Messenger; onClose: () => void; onOpen: (id: number) => void }) {
  const { t } = useLang();
  const [mode, setMode] = useState<Mode>("person");
  return (
    <Sheet title={t("newChat")} onClose={onClose}>
      <Tabs
        label={t("newChat")}
        tabs={[
          { id: "person", label: t("person") },
          { id: "group", label: t("newGroup") },
          { id: "join", label: t("joinGroup") },
        ]}
        value={mode}
        onChange={setMode}
      >
        {mode === "person" && <PersonPicker messenger={messenger} onOpen={onOpen} />}
        {mode === "group" && <GroupCreator messenger={messenger} onOpen={onOpen} />}
        {mode === "join" && <GroupJoiner messenger={messenger} onOpen={onOpen} />}
      </Tabs>
    </Sheet>
  );
}

function SearchBox({ value, onChange, label }: { value: string; onChange: (v: string) => void; label: string }) {
  return (
    <div className="field">
      <label className="sr-only" htmlFor="search">
        {label}
      </label>
      <input id="search" className="input" type="search" placeholder={label} value={value} onChange={(e) => onChange(e.target.value)} data-autofocus dir="auto" />
    </div>
  );
}

function ErrorLine({ error }: { error?: Key }) {
  const { t } = useLang();
  if (!error) return null;
  return (
    <div className="alert" role="alert">
      <Icon name="alert" />
      <span>{t(error)}</span>
    </div>
  );
}

function PersonPicker({ messenger, onOpen }: { messenger: Messenger; onOpen: (id: number) => void }) {
  const { t } = useLang();
  const [query, setQuery] = useState("");
  const { results, error } = useSearch(messenger.searchUsers, query);
  const [openError, setOpenError] = useState<Key>();

  const open = async (user: User) => {
    try {
      onOpen(await messenger.openDirect(user.id));
    } catch (e) {
      setOpenError(e instanceof ApiError ? e.words : "errServer");
    }
  };

  return (
    <>
      <SearchBox value={query} onChange={setQuery} label={t("searchPeople")} />
      <ErrorLine error={error ?? openError} />
      {results?.length === 0 && <p className="note">{t("noPeople")}</p>}
      <ul className="pick-list">
        {results?.map((u) => (
          <li key={u.id}>
            <button type="button" className="pick-row" onClick={() => void open(u)}>
              <Avatar id={u.id + 1000} name={u.displayName || u.username} small />
              <span className="who">
                <b><bdi>{u.displayName || u.username}</bdi></b>
                <span dir="ltr">@{u.username}</span>
              </span>
              <Icon name="chat" />
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

function GroupCreator({ messenger, onOpen }: { messenger: Messenger; onOpen: (id: number) => void }) {
  const { t } = useLang();
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Map<number, User>>(new Map());
  const { results, error } = useSearch(messenger.searchUsers, query);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<Key>();
  const [nameMissing, setNameMissing] = useState(false);

  const toggle = (u: User) =>
    setPicked((old) => {
      const next = new Map(old);
      if (next.has(u.id)) next.delete(u.id);
      else next.set(u.id, u);
      return next;
    });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setNameMissing(true);
    setBusy(true);
    try {
      onOpen(await messenger.createGroup(name.trim(), [...picked.keys()]));
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.words : "errServer");
      setBusy(false);
    }
  };

  // Picked people stay on the list even when the search no longer matches them.
  const shown = [...picked.values(), ...(results ?? []).filter((u) => !picked.has(u.id))];

  return (
    <form onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor="group-name">{t("groupName")}</label>
        <input
          id="group-name"
          className="input"
          value={name}
          maxLength={100}
          placeholder={t("groupNameHint")}
          onChange={(e) => {
            setName(e.target.value);
            setNameMissing(false);
          }}
          aria-invalid={nameMissing}
          dir="auto"
          data-autofocus
        />
      </div>
      <div className="section">
        <h3>{t("addPeople")}</h3>
        <SearchBox value={query} onChange={setQuery} label={t("searchPeople")} />
        <ErrorLine error={error ?? submitError} />
        <ul className="pick-list">
          {shown.map((u) => (
            <li key={u.id}>
              <label className="pick-row">
                <Avatar id={u.id + 1000} name={u.displayName || u.username} small />
                <span className="who">
                  <b><bdi>{u.displayName || u.username}</bdi></b>
                  <span dir="ltr">@{u.username}</span>
                </span>
                <input type="checkbox" checked={picked.has(u.id)} onChange={() => toggle(u)} />
              </label>
            </li>
          ))}
        </ul>
      </div>
      <button type="submit" className="btn btn-primary" style={{ width: "100%", marginTop: 16 }} disabled={busy}>
        <Icon name="group" />
        {busy ? t("working") : t("createGroup", { count: picked.size })}
      </button>
    </form>
  );
}

function GroupJoiner({ messenger, onOpen }: { messenger: Messenger; onOpen: (id: number) => void }) {
  const { t } = useLang();
  const [query, setQuery] = useState("");
  const { results, error } = useSearch(messenger.searchGroups, query);
  const [joinError, setJoinError] = useState<Key>();

  const join = async (g: GroupListing) => {
    try {
      onOpen(g.isMember ? g.id : await messenger.joinGroup(g.id));
    } catch (e) {
      setJoinError(e instanceof ApiError ? e.words : "errServer");
    }
  };

  return (
    <>
      <SearchBox value={query} onChange={setQuery} label={t("searchGroups")} />
      <ErrorLine error={error ?? joinError} />
      {results?.length === 0 && <p className="note">{t("noGroups")}</p>}
      <ul className="pick-list">
        {results?.map((g) => (
          <li key={g.id}>
            <div className="pick-row">
              <Avatar id={g.id} name={g.name} group small />
              <span className="who">
                <b><bdi>{g.name}</bdi></b>
                <span>{t("members", { count: g.memberCount })}</span>
              </span>
              <button type="button" className={`btn btn-small ${g.isMember ? "btn-ghost" : "btn-primary"}`} onClick={() => void join(g)}>
                {g.isMember ? t("joined") : t("join")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
