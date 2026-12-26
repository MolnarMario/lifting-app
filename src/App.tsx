import { useState } from "react";
import { TopBar } from "./components/TopBar";
import { Tabs } from "./components/Tabs";
import { TabPanel } from "./components/TabList";
import { DataModal } from "./components/DataModal";
import { ImportBanner, StoreBanners } from "./components/StoreBanners";
import { WorkoutTab } from "./components/workout/WorkoutTab";
import { PlatesTab } from "./components/plates/PlatesTab";
import type { PlatePreset } from "./components/plates/PlatesTab";
import { FoodTab } from "./components/food/FoodTab";
import { useUnit } from "./hooks/useUnit";
import type { TabKey } from "./lib/types";

export default function App() {
  const [tab, setTab] = useState<TabKey>("workout");
  const [unit, setUnit] = useUnit();
  const [platePreset, setPlatePreset] = useState<PlatePreset | null>(null);
  const [dataOpen, setDataOpen] = useState(false);

  /** Sends a logged set's weight (in display units) to the plate loader. */
  function loadOnBar(weight: number) {
    setPlatePreset((prev) => ({ value: weight, nonce: (prev?.nonce ?? 0) + 1 }));
    setTab("plates");
  }

  return (
    <div className="wrap">
      <TopBar unit={unit} onUnitChange={setUnit} />

      <StoreBanners />
      <ImportBanner />

      <Tabs tab={tab} onTabChange={setTab} />

      {/* Every tab stays mounted, so a half-typed set survives a look at the
          plates. `active` is for the parts too heavy to keep up while hidden. */}
      <TabPanel id="main" tab="workout" hidden={tab !== "workout"}>
        <WorkoutTab unit={unit} active={tab === "workout"} onLoadOnBar={loadOnBar} />
      </TabPanel>
      <TabPanel id="main" tab="plates" hidden={tab !== "plates"}>
        <PlatesTab unit={unit} preset={platePreset} />
      </TabPanel>
      <TabPanel id="main" tab="food" hidden={tab !== "food"}>
        <FoodTab unit={unit} active={tab === "food"} />
      </TabPanel>

      <div className="footer-note">
        <b>Ironlog</b> · saved on this device ·{" "}
        <button className="mc-ub" onClick={() => setDataOpen(true)}>
          Backup and restore
        </button>
      </div>

      {dataOpen && <DataModal onClose={() => setDataOpen(false)} />}
    </div>
  );
}
