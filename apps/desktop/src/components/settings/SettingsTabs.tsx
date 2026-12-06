import { useRef, useState, type KeyboardEvent } from "react";

/**
 * SettingsTabs — the section switcher under the Settings title.
 *
 * Settings grew to eight groups on one long page, so finding a row meant
 * scrolling past everything else. The groups now live in a few tabs,
 * each short enough to read at a glance.
 *
 * Standard tabs (WAI-ARIA tabs pattern): one tab stop for the whole row,
 * Left/Right/Home/End move between tabs and select them, and each tab
 * names the panel it controls. A tab can carry a `note` (for example
 * "Not set up"), shown as a small dot and spoken with the tab's name, so
 * the state does not rely on the dot alone.
 */

export interface SettingsTab<Id extends string> {
  id: Id;
  label: string;
  /** Something the user needs to do in this tab, e.g. "Not set up". */
  note?: string;
}

export interface SettingsTabsProps<Id extends string> {
  tabs: SettingsTab<Id>[];
  value: Id;
  onChange: (id: Id) => void;
}

export function tabId(id: string): string {
  return `settings-tab-${id}`;
}

export function panelId(id: string): string {
  return `settings-panel-${id}`;
}

export default function SettingsTabs<Id extends string>({
  tabs,
  value,
  onChange,
}: SettingsTabsProps<Id>) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.findIndex((t) => t.id === value);
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (at + last) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : -1;
    if (next < 0) return;
    event.preventDefault();
    onChange(tabs[next].id);
    refs.current[tabs[next].id]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label="Settings sections"
      onKeyDown={move}
      style={{
        display: "flex",
        gap: "var(--sp-6)",
        marginTop: "var(--sp-5)",
      }}
    >
      {tabs.map((tab) => (
        <Tab
          key={tab.id}
          tab={tab}
          selected={tab.id === value}
          onSelect={() => onChange(tab.id)}
          buttonRef={(el) => {
            refs.current[tab.id] = el;
          }}
        />
      ))}
    </div>
  );
}

function Tab<Id extends string>({
  tab,
  selected,
  onSelect,
  buttonRef,
}: {
  tab: SettingsTab<Id>;
  selected: boolean;
  onSelect: () => void;
  buttonRef: (el: HTMLButtonElement | null) => void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <button
      ref={buttonRef}
      type="button"
      role="tab"
      id={tabId(tab.id)}
      aria-selected={selected}
      aria-controls={panelId(tab.id)}
      aria-label={tab.note ? `${tab.label}, ${tab.note}` : undefined}
      title={tab.note}
      tabIndex={selected ? 0 : -1}
      onClick={onSelect}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "0 0 var(--sp-2)",
        background: "transparent",
        border: "none",
        borderBottom: `2px solid ${selected ? "var(--text-primary)" : "transparent"}`,
        cursor: "pointer",
        fontFamily: "var(--font-pixel-square)",
        fontSize: "var(--text-sm)",
        lineHeight: 1.2,
        whiteSpace: "nowrap",
        color:
          selected || hovered ? "var(--text-primary)" : "var(--text-secondary)",
        transition: "color 120ms ease, border-color 120ms ease",
      }}
    >
      {tab.label}
      {tab.note && (
        <span
          aria-hidden="true"
          style={{
            width: 6,
            height: 6,
            borderRadius: "50%",
            background: "var(--text-primary)",
            flexShrink: 0,
          }}
        />
      )}
    </button>
  );
}
