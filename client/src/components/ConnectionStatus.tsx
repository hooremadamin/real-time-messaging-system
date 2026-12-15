import type { ConnectionStatus } from "../../../protocol/src/client";
import { useLang } from "./context";
import { Icon } from "./Icon";

/** Always visible: a dot AND a word, never colour alone. */
export function ConnectionChip({ status }: { status: ConnectionStatus }) {
  const { t } = useLang();
  return (
    <span className="chip" data-status={status} role="status">
      <span className="dot" aria-hidden="true" />
      {t(status === "online" ? "online" : status === "connecting" ? "connecting" : "offline")}
    </span>
  );
}

/** Says what being offline means for the person's messages, and how many are waiting. */
export function OfflineBanner({ status, pending }: { status: ConnectionStatus; pending: number }) {
  const { t } = useLang();
  if (status === "online") return null; // while online, waiting messages are being sent right now
  return (
    <div className="banner" role="status">
      <Icon name={status === "offline" ? "wifiOff" : "clock"} />
      <span>
        {t(status === "offline" ? "offlineBanner" : "connectingBanner")}
        {pending > 0 && <> {t("waitingToSend", { count: pending })}</>}
      </span>
    </div>
  );
}
