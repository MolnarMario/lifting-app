import { PLATE_CONFIG, planLoad, readWeight, solveLoad } from "./plates.ts";
import { check } from "./testing.ts";

const kg = PLATE_CONFIG.kg, lb = PLATE_CONFIG.lb;
const show = (r: any) => r.plates.map((p: any) => `${p.count}x${p.plate.label}`).join(" + ") || "(none)";

let r = solveLoad(125, 20, 5, kg.plates);
check("kg 125 / 20 bar / 5 collars", [r.status, r.totalWeight, r.perSideWeight, show(r)], ["exact", 125, 50, "2x25 kg"]);

r = solveLoad(100, 20, 5, kg.plates);
check("kg 100 / 20 / 5", [r.status, r.totalWeight, r.perSideWeight, show(r)], ["exact", 100, 37.5, "1x25 kg + 1x10 kg + 1x2.5 kg"]);

r = solveLoad(225, 45, 0, lb.plates);
check("lb 225 / 45 bar", [r.status, r.totalWeight, r.perSideWeight, show(r)], ["exact", 225, 90, "2x45 lb"]);

r = solveLoad(20, 20, 5, kg.plates);
check("kg below min", [r.status, r.totalWeight], ["below-min", 25]);

r = solveLoad(25, 20, 5, kg.plates);
check("kg empty bar exactly at min", [r.status, r.totalWeight, show(r)], ["exact", 25, "(none)"]);

r = solveLoad(null, 20, 5, kg.plates);
check("null request", [r.status, r.totalWeight], ["empty", 0]);

// 101 kg cannot be made with standard plates: per side 38 -> 37.5 loadable, 0.5 short both sides = 1
r = solveLoad(101, 20, 5, kg.plates);
check("kg 101 rounds down", [r.status, r.totalWeight, r.shortBy], ["rounded", 100, 1]);

// micro plates close the gap
r = solveLoad(101, 20, 5, kg.platesRecord);
check("kg 101 with micro plates", [r.status, r.totalWeight, show(r)], ["exact", 101, "1x25 kg + 1x10 kg + 1x2.5 kg + 1x0.5 kg"]);

// float safety: 0.25 increments must not drift
r = solveLoad(126.5, 20, 5, kg.platesRecord);
check("kg 126.5 micro (reachable)", [r.status, r.totalWeight, r.perSideWeight, show(r)], ["exact", 126.5, 50.75, "2x25 kg + 1x0.5 kg + 1x0.25 kg"]);

// 126.25 needs 50.625/side; smallest plate is 0.25 so it is genuinely unloadable
r = solveLoad(126.25, 20, 5, kg.platesRecord);
check("kg 126.25 unreachable, rounds down", [r.status, r.totalWeight, r.shortBy], ["rounded", 126, 0.25]);

// Heaviest plate first, by choice: 35 + 25 would be one plate fewer.
r = solveLoad(165, 45, 0, lb.plates);
check("lb 165 loads heaviest first", [r.status, r.totalWeight, show(r)], ["exact", 165, "1x45 lb + 1x10 lb + 1x5 lb"]);

// planning: what gets loaded, and how it differs from what was asked for
const plan = (...args: Parameters<typeof planLoad>) => {
  const p = planLoad(...args);
  return [p.value, p.belowMin && "below", p.aboveMax && "above", p.rounded && "rounded"].filter((x) => x !== false);
};
check("kg 101 rounds to 100", plan(101, "kg", 20, 5, false, 515), [100, "rounded"]);
check("kg 101 with micro plates is exact", plan(101, "kg", 20, 5, true, 515), [101]);
check("lb 227 rounds to 225", plan(227, "lb", 45, 0, false, 1135), [225, "rounded"]);
check("lb 132.5 rounds to a loadable weight", plan(132.5, "lb", 45, 0, false, 1135), [135, "rounded"]);
check("kg 125 is left alone", plan(125, "kg", 20, 5, false, 515), [125]);
check("20 kg on a 25 kg empty bar is below the minimum, not rounded up", plan(20, "kg", 20, 5, false, 515), [20, "below"]);
check("the same 20 kg with collars off is the bar", plan(20, "kg", 20, 0, false, 515), [20]);
check("over the maximum", plan(800, "kg", 20, 5, false, 515), [515, "above"]);
check("over the maximum with micro plates", plan(99999, "kg", 20, 5, true, 515), [515, "above"]);
check("the maximum is a weight this bar can make", plan(2000, "lb", 33, 1, false, 1135), [1134, "above"]);
check("220.46 lb, as sent from a 100 kg set", plan(220.46, "lb", 45, 0, false, 1135), [220, "rounded"]);
check("nothing asked for", plan(null, "kg", 20, 5, false, 515), [null]);

// typing: a number is kept as written or refused whole
const typed = (raw: string) => readWeight(raw) && [readWeight(raw)!.text, readWeight(raw)!.value];
check("135.0 stays 135", typed("135.0"), ["135.0", 135]);
check("a decimal comma", typed("102,5"), ["102.5", 102.5]);
check("half typed", [typed("102."), typed("."), typed("")], [["102.", 102], [".", null], ["", null]]);
check("surrounding spaces", typed(" 225 "), ["225", 225]);
check("anything else is refused", ["1,135", "1.135,5", "225 lb", "-20", "1e3", "12.345"].map(typed), [null, null, null, null, null, null]);

// max heavy load
r = solveLoad(515, 20, 5, kg.plates);
check("kg 515 max", [r.status, r.totalWeight, r.perSideWeight], ["exact", 515, 245]);
