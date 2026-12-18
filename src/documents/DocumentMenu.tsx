import { FC, KeyboardEvent, ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useDismissable } from "../core/useDismissable.ts";

interface DocumentMenuProps {
  x: number;
  y: number;
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** Right-click menu shell: stays on screen, closes on Escape or an outside click. */
export const DocumentMenu: FC<DocumentMenuProps> = ({ x, y, label, onClose, children }) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  useDismissable(true, onClose, menuRef, { autoFocus: true, group: "documents-menu" });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    setPosition({
      left: Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8)),
    });
  }, [x, y]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? []
    );
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    items[(index + step + items.length) % items.length]?.focus();
  };

  return (
    <div
      ref={menuRef}
      className="docs-menu"
      style={position}
      role="menu"
      aria-label={label}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {children}
    </div>
  );
};

interface MenuItemProps {
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}

export const MenuItem: FC<MenuItemProps> = ({ icon, danger = false, disabled, onSelect, children }) => (
  <button
    type="button"
    role="menuitem"
    className={`docs-menu-item ${danger ? "is-danger" : ""}`}
    disabled={disabled}
    onClick={onSelect}
  >
    <span className="docs-menu-icon" aria-hidden="true">
      {icon}
    </span>
    <span className="docs-menu-label">{children}</span>
  </button>
);
