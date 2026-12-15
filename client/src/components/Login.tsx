import { useState, type FormEvent } from "react";
import { api, ApiError, type Session } from "../lib/api";
import { LANGS, type Key } from "../lib/i18n";
import { useLang } from "./context";
import { Logo } from "./Logo";
import { Icon } from "./Icon";
import { Tabs } from "./Tabs";

type Mode = "login" | "register";

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

/** Fields that fail the server's rules, checked before sending so the person sees it at once. */
export function invalidFields(mode: Mode, username: string, password: string): string[] {
  const bad: string[] = [];
  if (!USERNAME_RE.test(username.trim())) bad.push("username");
  if (mode === "register" ? password.length < 6 || password.length > 72 : password.length === 0) bad.push("password");
  return bad;
}

export function Login({ onLogin, notice }: { onLogin: (s: Session) => void; notice?: Key }) {
  const { t, lang, setLang } = useLang();
  const [mode, setMode] = useState<Mode>("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | undefined>(notice);
  const [badFields, setBadFields] = useState<string[]>([]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const bad = invalidFields(mode, username, password);
    setBadFields(bad);
    if (bad.length) return setError("errInvalidInput");
    setBusy(true);
    setError(undefined);
    try {
      const session =
        mode === "login" ? await api.login(username.trim(), password) : await api.register(username.trim(), password, displayName.trim() || undefined);
      onLogin(session);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.words);
        setBadFields(err.code === "USERNAME_TAKEN" ? ["username"] : err.fields);
      } else setError("errServer");
    } finally {
      setBusy(false);
    }
  }

  const otherLang = LANGS.find((l) => l.id !== lang)!;

  return (
    <main className="login">
      <div className="login-card glass">
        <button type="button" className="btn btn-ghost btn-small lang-switch" onClick={() => setLang(otherLang.id)} lang={otherLang.id}>
          <Icon name="globe" />
          {otherLang.label}
        </button>
        <div className="brand">
          <Logo size={52} beat />
          <div>
            <h1>{t("appName")}</h1>
            <p className="tagline">{t("tagline")}</p>
          </div>
        </div>

        <Tabs
          label={t("appName")}
          tabs={[
            { id: "login", label: t("loginTab") },
            { id: "register", label: t("registerTab") },
          ]}
          value={mode}
          onChange={(m) => {
            setMode(m);
            setError(undefined);
            setBadFields([]);
          }}
        >
          <form onSubmit={submit} noValidate>
            {error && (
              <div className={`alert${error === "sessionExpired" ? " info" : ""}`} role="alert">
                <Icon name={error === "errNetwork" ? "wifiOff" : "alert"} />
                <span>{t(error)}</span>
              </div>
            )}

            <div className="field">
              <label htmlFor="username">{t("username")}</label>
              <input
                id="username"
                className="input"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                dir="ltr"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                aria-invalid={badFields.includes("username")}
                aria-describedby="username-hint"
                required
              />
              <span className="hint" id="username-hint">
                {t("usernameHint")}
              </span>
            </div>

            <div className="field">
              <label htmlFor="password">{t("password")}</label>
              <div className="input-wrap">
                <input
                  id="password"
                  className="input"
                  type={showPassword ? "text" : "password"}
                  autoComplete={mode === "login" ? "current-password" : "new-password"}
                  dir="ltr"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  aria-invalid={badFields.includes("password")}
                  aria-describedby={mode === "register" ? "password-hint" : undefined}
                  required
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-pressed={showPassword}
                  aria-label={showPassword ? t("hidePassword") : t("showPassword")}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  <Icon name={showPassword ? "eyeOff" : "eye"} />
                </button>
              </div>
              {mode === "register" && (
                <span className="hint" id="password-hint">
                  {t("passwordHint")}
                </span>
              )}
            </div>

            {mode === "register" && (
              <div className="field">
                <label htmlFor="display-name">{t("displayName")}</label>
                <input
                  id="display-name"
                  className="input"
                  autoComplete="name"
                  dir="auto"
                  value={displayName}
                  maxLength={64}
                  onChange={(e) => setDisplayName(e.target.value)}
                  aria-describedby="display-name-hint"
                />
                <span className="hint" id="display-name-hint">
                  {t("displayNameHint")}
                </span>
              </div>
            )}

            <button className="btn btn-primary" type="submit" disabled={busy}>
              {busy ? t("working") : mode === "login" ? t("loginButton") : t("registerButton")}
            </button>
          </form>
        </Tabs>
      </div>
    </main>
  );
}
