import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useLang } from "./context";
import { Icon } from "./Icon";

/**
 * A panel over the app (bottom sheet on phones, centred on wide screens).
 * Uses the native modal <dialog>: Escape closes it, focus moves into it and
 * returns to the button that opened it, and the page behind cannot be reached.
 */
export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const { t } = useLang();

  // Read during the first render, before React moves focus into the sheet (autoFocus).
  const [opener] = useState(() => document.activeElement as HTMLElement | null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // showModal() focuses the first button (Close); move on to the main field when there is one.
    dialog.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    return () => {
      if (dialog.open) dialog.close();
      opener?.focus?.();
    };
  }, [opener]);

  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose(); // a tap on the dimmed area outside
      }}
    >
      <div className="sheet-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t("close")}>
          <Icon name="close" />
        </button>
      </div>
      <div className="sheet-body no-scrollbar">{children}</div>
    </dialog>
  );
}
