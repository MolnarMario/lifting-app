import { ClipboardList, Layers, Utensils } from "lucide-react";
import { TabList } from "./TabList";
import type { TabKey } from "../lib/types";

interface Props {
  tab: TabKey;
  onTabChange: (t: TabKey) => void;
}

const TABS: { key: TabKey; label: string; Icon: typeof ClipboardList }[] = [
  { key: "workout", label: "Workout", Icon: ClipboardList },
  { key: "plates", label: "Plates", Icon: Layers },
  { key: "food", label: "Food", Icon: Utensils },
];

const ITEMS = TABS.map(({ key, label, Icon }) => ({
  key,
  label: (
    <>
      <Icon aria-hidden="true" />
      {label}
    </>
  ),
}));

export function Tabs({ tab, onTabChange }: Props) {
  return <TabList id="main" label="Sections" tabs={ITEMS} value={tab} onChange={onTabChange} className="tabs" />;
}
