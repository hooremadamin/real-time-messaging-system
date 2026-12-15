/**
 * The Pulse mark: a chat bubble with a heartbeat line. The same drawing as
 * public/icon.svg and docs/brand/. Decorative: the name is always written next to it.
 * With `beat`, the line draws itself once (skipped under reduced motion).
 */
export function Logo({ size = 48, beat = false }: { size?: number; beat?: boolean }) {
  return (
    <svg className={beat ? "logo beat" : "logo"} width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="16" fill="#0d1524" />
      <path d="M14 22a8 8 0 0 1 8-8h20a8 8 0 0 1 8 8v12a8 8 0 0 1-8 8H28l-9 7v-7.5A8 8 0 0 1 14 34z" fill="var(--accent)" />
      <path
        className="logo-line"
        d="M18 28h7l3-7 4 15 4-12 3 4h7"
        pathLength={1}
        fill="none"
        stroke="#0d1524"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
