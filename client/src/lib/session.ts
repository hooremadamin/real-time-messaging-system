/**
 * The login and the app's settings, kept in the browser.
 * The login is kept per tab first (sessionStorage), so two tabs can be two
 * different users when testing on one laptop, and also in localStorage, so a
 * phone stays logged in when the app is reopened.
 */
import type { ProtocolName } from "../../../protocol/src/message";
import type { Session } from "./api";
import type { Lang } from "./i18n";

const SESSION = "chat:session";
const LANG = "chat:lang";
const PROTOCOL = "chat:protocol";

function read<T>(storage: Storage, key: string): T | undefined {
  try {
    const raw = storage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

export function loadSession(): Session | undefined {
  return read<Session>(sessionStorage, SESSION) ?? read<Session>(localStorage, SESSION);
}

export function saveSession(session: Session) {
  const raw = JSON.stringify(session);
  sessionStorage.setItem(SESSION, raw);
  localStorage.setItem(SESSION, raw);
}

export function clearSession() {
  const mine = sessionStorage.getItem(SESSION);
  sessionStorage.removeItem(SESSION);
  if (localStorage.getItem(SESSION) === mine) localStorage.removeItem(SESSION);
}

export function loadLang(): Lang {
  const saved = localStorage.getItem(LANG);
  if (saved === "en" || saved === "ar") return saved;
  return navigator.language.toLowerCase().startsWith("ar") ? "ar" : "en";
}

export const saveLang = (lang: Lang) => localStorage.setItem(LANG, lang);

export const loadProtocol = (): ProtocolName => (localStorage.getItem(PROTOCOL) === "custom" ? "custom" : "json");
export const saveProtocol = (p: ProtocolName) => localStorage.setItem(PROTOCOL, p);
