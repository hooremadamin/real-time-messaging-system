import { hueOf, initialsOf } from "../lib/chatList";
import { Icon } from "./Icon";

export function Avatar({ id, name, group = false, small = false }: { id: number; name: string; group?: boolean; small?: boolean }) {
  return (
    <span className={`avatar${small ? " small" : ""}`} style={{ "--h": hueOf(id) } as React.CSSProperties} aria-hidden="true">
      {group ? <Icon name="group" /> : initialsOf(name)}
    </span>
  );
}
