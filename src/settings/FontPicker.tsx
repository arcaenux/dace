import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { fontLabel, type FontChoices, type SystemFont } from "./fonts";
import {
  buildFontChoices,
  filterFontChoices,
  FONT_PREVIEW_SENTENCE,
  getFontVirtualWindow,
  roleKey,
  ROLE_DEFAULTS,
  type FontFilter,
  type FontPickerChoice,
  type FontRole,
} from "./fontPickerModel";

const ROW_HEIGHT = 38;
const LIST_HEIGHT = 266;
const GROUP_ORDER = ["Built in", "Recently used", "Installed fonts"] as const;

export interface FontPickerProps {
  label: string;
  role: FontRole;
  /** All four font settings: "same as" choices and previews depend on them. */
  current: FontChoices;
  fonts: SystemFont[];
  recent: string[];
  canEnumerate: boolean;
  disabled?: boolean;
  onChange: (font: string) => void;
}

export function FontPicker({ label, role, current: currentSettings, fonts, recent, canEnumerate, disabled = false, onChange }: FontPickerProps) {
  const value = currentSettings[roleKey(role)];
  const defaultValue = ROLE_DEFAULTS[role];
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FontFilter>("all");
  const [activeIndex, setActiveIndex] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const choices = useMemo(
    () => buildFontChoices({ role, fonts, recent, current: currentSettings, canEnumerate }),
    [role, fonts, recent, currentSettings, canEnumerate]
  );
  const filtered = useMemo(() => filterFontChoices(choices, query, filter), [choices, query, filter]);
  const groupedRows = useMemo(() => {
    const rows: Array<{ kind: "heading"; label: string } | { kind: "choice"; choice: FontPickerChoice; choiceIndex: number }> = [];
    for (const group of GROUP_ORDER) {
      const items = filtered.filter((choice) => choice.group === group);
      if (!items.length) continue;
      rows.push({ kind: "heading", label: group });
      for (const choice of items) rows.push({ kind: "choice", choice, choiceIndex: filtered.indexOf(choice) });
    }
    return rows;
  }, [filtered]);
  const current = choices.find((choice) => choice.value === value);
  const missing = Boolean(current && !current.installed);
  const activeChoice = filtered[Math.min(activeIndex, Math.max(0, filtered.length - 1))];
  const virtual = getFontVirtualWindow(groupedRows.length, scrollTop, LIST_HEIGHT, ROW_HEIGHT, 5);
  const visibleRows = groupedRows.slice(virtual.start, virtual.end);

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => searchRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !wrapperRef.current?.contains(event.target)) close();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
    // close is stable within the open picker lifecycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (activeIndex >= filtered.length) setActiveIndex(Math.max(0, filtered.length - 1));
  }, [activeIndex, filtered.length]);

  useEffect(() => {
    if (!open || !activeChoice || !listRef.current) return;
    const rowIndex = groupedRows.findIndex((row) => row.kind === "choice" && row.choice === activeChoice);
    if (rowIndex < 0) return;
    const top = rowIndex * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < listRef.current.scrollTop) listRef.current.scrollTop = top;
    else if (bottom > listRef.current.scrollTop + LIST_HEIGHT) listRef.current.scrollTop = bottom - LIST_HEIGHT;
  }, [open, activeChoice, groupedRows]);

  function close(restoreFocus = false) {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => triggerRef.current?.focus());
  }

  function openPicker(startAtSelected = true) {
    if (disabled) return;
    // Start where the choice is: the full list, at the selected font.
    setQuery("");
    setFilter("all");
    const all = filterFontChoices(choices, "", "all");
    const selectedIndex = all.findIndex((choice) => choice.value === value);
    setActiveIndex(startAtSelected && selectedIndex >= 0 ? selectedIndex : 0);
    setOpen(true);
  }

  function choose(choice: FontPickerChoice) {
    onChange(choice.value);
    close(true);
  }

  function onPickerKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (open && event.target !== searchRef.current && (event.key === "ArrowDown" || event.key === "ArrowUp") && filtered.length) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => (index + direction + filtered.length) % filtered.length);
      searchRef.current?.focus();
    }
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!filtered.length) return;
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((index) => (index + direction + filtered.length) % filtered.length);
    } else if (event.key === "Home" && filtered.length) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && filtered.length) {
      event.preventDefault();
      setActiveIndex(filtered.length - 1);
    } else if (event.key === "Enter" && activeChoice) {
      event.preventDefault();
      choose(activeChoice);
    }
  }

  const previewFamily = (activeChoice ?? current)?.stack;
  const inputId = `font-picker-search-${role}`;
  const listId = `font-picker-list-${role}`;
  const activeId = activeChoice ? `${listId}-choice-${activeIndex}` : undefined;
  const triggerText = fontLabel(value);
  const triggerDetail = current?.detail ? `(${current.detail})` : null;

  return (
    <div className="font-picker" ref={wrapperRef} onKeyDown={onPickerKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="font-picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${label}: ${triggerText}${triggerDetail ? ` ${triggerDetail}` : ""}${missing ? " (not installed)" : ""}. Choose font`}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openPicker();
          }
        }}
        onClick={() => open ? close() : openPicker()}
      >
        <span className="font-picker-trigger-value" style={{ fontFamily: current?.stack }}>
          {triggerText}
          {triggerDetail && <span className="font-picker-detail"> {triggerDetail}</span>}
          {missing ? " (not installed)" : ""}
        </span>
        {value === defaultValue && <span className="font-picker-default-tag">Default</span>}
        <span className="font-picker-trigger-mark" aria-hidden="true">⌄</span>
      </button>
      {open && (
        <div className="font-picker-popover" role="dialog" aria-label={`${label} font picker`}>
          <div className="font-picker-search-wrap">
            <span className="font-picker-search-mark" aria-hidden="true">⌕</span>
            <input
              ref={searchRef}
              id={inputId}
              type="search"
              role="combobox"
              aria-expanded="true"
              value={query}
              placeholder="Search fonts"
              aria-label={`Search fonts for ${label}`}
              aria-controls={listId}
              aria-activedescendant={activeId}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
                setScrollTop(0);
                if (listRef.current) listRef.current.scrollTop = 0;
              }}
              onKeyDown={onSearchKeyDown}
            />
            {query && <button type="button" className="font-picker-clear" aria-label="Clear font search" onClick={() => { setQuery(""); setActiveIndex(0); }}>×</button>}
          </div>
          <div className="font-picker-filters" aria-label="Filter fonts">
            {(["all", "serif", "sans", "mono"] as FontFilter[]).map((item) => (
              <button key={item} type="button" aria-pressed={filter === item} onClick={() => {
                setFilter(item);
                setActiveIndex(0);
                setScrollTop(0);
                if (listRef.current) listRef.current.scrollTop = 0;
              }}>
                {item === "all" ? "All" : item === "sans" ? "Sans" : item === "mono" ? "Mono" : "Serif"}
              </button>
            ))}
          </div>
          <div
            className="font-picker-list"
            ref={listRef}
            onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          >
            <div role="presentation" style={{ height: virtual.totalHeight, position: "relative" }}>
              <div id={listId} role="listbox" aria-label={`${label} fonts`} aria-activedescendant={activeId} style={{ transform: `translateY(${virtual.offsetTop}px)` }}>
                {visibleRows.map((row, offset) => {
                  const index = virtual.start + offset;
                  if (row.kind === "heading") return <div role="presentation" className="font-picker-group" key={`group-${row.label}-${index}`}>{row.label}</div>;
                  const { choice, choiceIndex } = row;
                  const selected = choice.value === value;
                  return (
                    <button
                      id={`${listId}-choice-${choiceIndex}`}
                      className={`font-picker-option ${selected ? "is-selected" : ""} ${choiceIndex === activeIndex ? "is-active" : ""}`}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      key={`${choice.group}-${choice.value}`}
                      style={{ fontFamily: choice.stack }}
                      onMouseEnter={() => setActiveIndex(choiceIndex)}
                      onClick={() => choose(choice)}
                    >
                      <span>{choice.label}</span>
                      {choice.detail && <span className="font-picker-detail">{choice.detail}</span>}
                      {choice.isDefault && <span className="font-picker-default-tag">Default</span>}
                      {!choice.installed && <span className="font-picker-not-installed">(not installed)</span>}
                      {selected && <span className="font-picker-check" aria-hidden="true">✓</span>}
                    </button>
                  );
                })}
              </div>
            </div>
            {filtered.length === 0 && <p className="font-picker-empty">No fonts match this search.</p>}
          </div>
          <div className="font-picker-preview" aria-live="polite">
            <span>Preview</span>
              <p style={{ fontFamily: previewFamily }}>{FONT_PREVIEW_SENTENCE}</p>
          </div>
        </div>
      )}
      {value !== defaultValue && (
        <button type="button" className="font-picker-reset" onClick={() => { onChange(defaultValue); close(true); }} disabled={disabled}>
          Reset
        </button>
      )}
      {missing && <span className="font-picker-missing-note">This font is not installed, so Dace shows the {role === "heading" ? "system serif" : role === "code" ? "system monospace" : "system font"} instead.</span>}
    </div>
  );
}
