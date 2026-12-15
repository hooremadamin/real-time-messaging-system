import { useMemo } from "react";
import { frameSize } from "../../../protocol/src/codec";
import { customCodec } from "../../../protocol/src/customCodec";
import { jsonCodec } from "../../../protocol/src/jsonCodec";
import { build, type ProtocolName } from "../../../protocol/src/message";
import type { User } from "../lib/api";
import { LANGS } from "../lib/i18n";
import type { MessengerState } from "../state/messenger";
import { ConnectionChip } from "./ConnectionStatus";
import { useLang } from "./context";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";

/**
 * Real sizes of the same 20-letter chat message in both formats, computed with
 * the protocol's own encoders (not a made-up figure).
 */
function sampleSizes(): Record<ProtocolName, number> {
  const sample = build.chat(1, "x".repeat(20));
  return { json: frameSize(jsonCodec, sample), custom: frameSize(customCodec, sample) };
}

export function SettingsSheet({
  user,
  state,
  onProtocol,
  onLogout,
  onClose,
}: {
  user: User;
  state: MessengerState;
  onProtocol: (p: ProtocolName) => void;
  onLogout: () => void;
  onClose: () => void;
}) {
  const { t, lang, setLang } = useLang();
  const sizes = useMemo(sampleSizes, []);
  const other: ProtocolName = state.protocol === "json" ? "custom" : "json";

  return (
    <Sheet title={t("settings")} onClose={onClose}>
      <div className="section">
        <h3>{t("account")}</h3>
        <p className="note" style={{ color: "var(--text)" }}>
          {t("loggedInAs", { name: user.displayName || user.username, username: user.username })}
        </p>
        <button type="button" className="btn btn-ghost" style={{ marginTop: 10 }} onClick={onLogout}>
          <Icon name="leave" flip />
          {t("logOut")}
        </button>
      </div>

      <fieldset className="section" style={{ border: 0, padding: 0, margin: "18px 0 0" }}>
        <legend className="section-legend">
          <h3>{t("language")}</h3>
        </legend>
        {LANGS.map((l) => (
          <label key={l.id} className="radio-row" lang={l.id}>
            <input type="radio" name="lang" checked={lang === l.id} onChange={() => setLang(l.id)} />
            <span>{l.label}</span>
          </label>
        ))}
      </fieldset>

      <fieldset className="section" style={{ border: 0, padding: 0, margin: "18px 0 0" }}>
        <legend>
          <h3>{t("protocol")}</h3>
        </legend>
        {(["json", "custom"] as const).map((p) => (
          <label key={p} className="radio-row">
            <input type="radio" name="protocol" checked={state.protocol === p} onChange={() => onProtocol(p)} />
            <span>{t(p === "json" ? "protocolJson" : "protocolCustom")}</span>
          </label>
        ))}
        <p className="note" role="status">
          {t("protocolEffect", { size: sizes[state.protocol], other: sizes[other] })}
        </p>
      </fieldset>

      <div className="section">
        <h3>{t("connection")}</h3>
        <ConnectionChip status={state.status} />
        <p className="note">{state.rtt !== undefined ? t("roundTrip", { ms: state.rtt }) : t("roundTripUnknown")}</p>
        {state.pendingCount > 0 && <p className="note">{t("waitingToSend", { count: state.pendingCount })}</p>}
        <a className="btn btn-ghost btn-small" style={{ marginTop: 10, textDecoration: "none" }} href="/dashboard" target="_blank" rel="noreferrer">
          <Icon name="chart" />
          {t("dashboard")}
        </a>
      </div>

      <details className="explain">
        <summary>{t("howItWorks")}</summary>
        <ul>
          <li>
            <Icon name="clock" className="icon inline" /> {t("howSending")}
          </li>
          <li>
            <Icon name="check" className="icon inline" /> {t("howSent")}
          </li>
          <li>
            <Icon name="checks" className="icon inline" /> {t("howDelivered")}
          </li>
          <li>
            <Icon name="alert" className="icon inline" /> {t("howNotSent")}
          </li>
          <li>
            <Icon name="wifiOff" className="icon inline" /> {t("howOffline")}
          </li>
        </ul>
      </details>
    </Sheet>
  );
}
