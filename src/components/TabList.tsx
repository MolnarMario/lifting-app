import type { KeyboardEvent, ReactNode } from "react";

interface Props<K extends string> {
  /** Ties the tabs to their panel; unique per tab list. */
  id: string;
  label: string;
  tabs: { key: K; label: ReactNode }[];
  value: K;
  onChange: (next: K) => void;
  className: string;
  tabClass?: string;
}

/** Tabs with the keyboard behaviour the role promises: one Tab stop, arrows to move. */
export function TabList<K extends string>({ id, label, tabs, value, onChange, className, tabClass = "" }: Props<K>) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const at = tabs.findIndex((t) => t.key === value);
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight" ? (at === last ? 0 : at + 1)
      : event.key === "ArrowLeft" ? (at === 0 ? last : at - 1)
      : event.key === "Home" ? 0
      : event.key === "End" ? last
      : null;
    if (next === null) return;
    event.preventDefault();
    onChange(tabs[next].key);
    event.currentTarget.querySelectorAll<HTMLElement>("[role=tab]")[next]?.focus();
  }

  return (
    <div className={className} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const on = tab.key === value;
        return (
          <button
            key={tab.key}
            role="tab"
            id={`${id}-tab-${tab.key}`}
            aria-selected={on}
            aria-controls={on ? `${id}-panel-${tab.key}` : undefined}
            tabIndex={on ? 0 : -1}
            className={[tabClass, on ? "on" : ""].filter(Boolean).join(" ")}
            onClick={() => onChange(tab.key)}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

interface PanelProps {
  id: string;
  tab: string;
  hidden?: boolean;
  className?: string;
  children: ReactNode;
}

export function TabPanel({ id, tab, hidden, className, children }: PanelProps) {
  return (
    <div role="tabpanel" id={`${id}-panel-${tab}`} aria-labelledby={`${id}-tab-${tab}`} hidden={hidden} className={className}>
      {children}
    </div>
  );
}
