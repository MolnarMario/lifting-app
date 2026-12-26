import { migrationAvailable, noteHandled, OLD_KEYS, planCopyForward, runMigration } from "./migrate.ts";
import { MemoryBackend, RecordStore } from "./records.ts";
import type { DayLog } from "./types.ts";
import type { FoodDay, FoodGoals } from "./food.ts";
import { buildBackup, readBackup } from "./backup.ts";
import { check } from "./testing.ts";

/**
 * The imports, run against storage shaped exactly as earlier versions wrote it
 * (legacy/index.html is the reference for the original build).
 */

type Saved = Record<string, unknown>;

/** A read-only stand-in for localStorage: strings are raw text, anything else is stored as JSON. */
const reader = (saved: Saved) => (key: string) =>
  key in saved ? (typeof saved[key] === "string" ? (saved[key] as string) : JSON.stringify(saved[key])) : null;

async function start(saved: Saved, backend = new MemoryBackend()) {
  const read = reader(saved);
  let damaged: string[] = [];
  const store = await RecordStore.open(backend, {
    copy: (getMeta) => {
      const found = planCopyForward(getMeta, read);
      damaged = found.damaged;
      return found.plan;
    },
  });
  const ok = await store.flush();
  return { backend, store, read, ok, damaged };
}

const NEW_DAY = {
  sets: [{ id: "n1", groupId: "g", exerciseId: "def-bench-press", weight: 90, reps: 3, intensityType: "none", intensityValue: null }],
  readinessOn: false,
  notes: "",
};

// Sets as the original build wrote them: capitalised stances, a null stance
// where none applies, and `timed` on every set.
const LEGACY_DAYS = {
  "2025-06-01": {
    entries: [
      { id: "a", groupId: "g1", exerciseName: "Squat", stance: null, weight: 100, reps: 5, unit: "kg", intensityType: "RPE", intensityValue: 8, straps: false, beltless: true, kneeGear: "Wraps", timed: false },
      // The old form saved an empty weight box as null: bodyweight work.
      { id: "b", groupId: "g2", exerciseName: "Pull-Up", stance: null, weight: null, reps: 10, unit: "kg", intensityType: "-", intensityValue: null, timed: false },
      // Not in the library: must survive as a custom exercise, not vanish.
      { id: "c", groupId: "g3", exerciseName: "Zercher Squat", stance: null, weight: 135, reps: 8, unit: "lb", intensityType: "-", timed: false },
      // No reps: nothing to represent.
      { id: "d", groupId: "g4", exerciseName: "Squat", weight: 100, reps: null, unit: "kg" },
      // No exercise: nothing to file it under.
      { id: "e", groupId: "g5", exerciseName: "", weight: 100, reps: 5, unit: "kg" },
      { id: "f", groupId: "g6", exerciseName: "Deadlift", stance: "Sumo", weight: 180, reps: 1, unit: "kg", intensityType: "%", intensityValue: 90, timed: false },
      { id: "g", groupId: "g7", exerciseName: "RDL", stance: " conventional ", weight: 120, reps: 8, unit: "kg", intensityType: "-", timed: false },
      // A built-in the user had marked as held for time.
      { id: "h", groupId: "g8", exerciseName: "Split Squat", stance: null, weight: 20, reps: 60, unit: "kg", intensityType: "-", timed: true },
    ],
    start: "17:00",
    end: "18:15",
    rating: 4,
    notesOn: true,
    notes: "felt strong",
  },
  // Logged in the new build while the import banner was put off.
  "2026-10-01": NEW_DAY,
};

const LEGACY: Saved = {
  "ironlog.days": LEGACY_DAYS,
  "ironlog.maxes": { squat: 225, bench: null, deadlift: 500, unit: "lb" },
  "ironlog.custom": [{ id: "k3j2", name: "Sled Hold", group: "Other", timed: true, custom: true }],
  "macroJournal.v1": {
    foods: [],
    // A day is a bare array of entries; water, cans and bodyweight live in extra.byDay.
    days: {
      "2025-06-01": [
        { id: "e1", foodId: "df-potatoes", name: "Potatoes", type: "solid", kcal: 77, protein: 2, fat: 0.1, carbs: 17, fiber: 2.2, qty: 200 },
        { id: "e2", foodId: "cf-milk", name: "Milk", type: "liquid", kcal: 60, protein: 3.4, fat: 3.2, carbs: 4.8, fiber: 0, qty: 236.6, qu: "floz" },
      ],
    },
    goal: { kcal: 2500, protein: 180 },
    removedFoods: [],
    foodOv: { "df-potatoes": { kcal: 80 } },
    extra: {
      byDay: {
        "2025-06-01": { water: 1500, monster: 2, bw: 82.5 },
        "2025-06-02": { water: 500, monster: 0, bf: 15 },
      },
      water: 3000,
    },
  },
};

// --- the previous release's data moves over on its own -------------------------

{
  const saved: Saved = {
    "ironlog.days": { "2026-10-01": NEW_DAY },
    "ironlog.maxes": { squat: 180, bench: 120, deadlift: null },
    "ironlog.removed": ["def-dips"],
    "ironlog.food.v1": { foods: [], days: { "2026-10-01": { entries: [], water: 500, bw: 80, cans: 0 } }, goal: { kcal: 2400 }, removedFoods: ["df-potatoes"] },
  };
  const first = await start(saved);
  const { store } = first;
  check("current data needs no import", migrationAvailable(store, first.read), false);
  check("workouts, food, goals and libraries are copied", [
    store.view("workout")["2026-10-01"].sets.length,
    store.view("food")["2026-10-01"].water,
    store.view("doc").goals.kcal,
    store.view("doc").removedFoods,
    store.view("doc").removedExercises,
    store.view("doc").maxes.squat,
  ], [1, 500, 2400, ["df-potatoes"], ["def-dips"], 180]);

  store.update<DayLog>("workout/2026-10-01", (d) => ({ ...d, sets: [] }));
  await store.flush();
  const second = await start(saved, first.backend);
  check("a second start does not bring back what was deleted since", second.store.view("workout")["2026-10-01"].sets, []);

  // A tab left open across the update goes on writing the old keys.
  const later = { ...saved, "ironlog.days": { "2026-10-01": NEW_DAY, "2026-10-03": NEW_DAY } };
  const third = await start(later, first.backend);
  check("only the day that tab added is copied", [
    third.store.view("workout")["2026-10-01"].sets.length,
    third.store.view("workout")["2026-10-03"].sets.length,
  ], [0, 1]);
}

{
  // That tab and this version both go on from the same copy.
  const day = (over: Saved = {}, sets: unknown[] = [NEW_DAY.sets[0]]) => ({ ...NEW_DAY, ...over, sets });
  const heavier = { ...NEW_DAY.sets[0], weight: 115 };
  const saved = (days: Saved, water: number, custom: unknown[]): Saved => ({
    "ironlog.days": days,
    "ironlog.food.v1": { foods: [], days: { "2026-10-01": { entries: [], water, bw: null, cans: 0 } }, goal: {}, removedFoods: [] },
    "ironlog.custom": custom,
  });
  const sled = { id: "cx-sled", name: "Sled", group: "Other", isCustom: true };
  const { backend, store } = await start(saved({ "2026-10-01": day(), "2026-10-02": day(), "2026-10-04": day() }, 500, [sled]));
  store.update<DayLog>("workout/2026-10-02", (d) => ({ ...d, sets: d.sets.map((x) => ({ ...x, weight: 95 })) }));
  store.update<FoodDay>("food/2026-10-01", (d) => ({ ...d, water: d.water + 250 }));
  await store.flush();

  const changed = saved({ "2026-10-01": day({}, [heavier]), "2026-10-02": day({}, [heavier]), "2026-10-04": day({}, []) }, 750, []);
  const again = await start(changed, backend);
  const weights = (date: string) => again.store.view("workout")[date].sets.map((x) => x.weight);
  check("a set the older tab changed is taken over", weights("2026-10-01"), [115]);
  check("one it deleted goes", weights("2026-10-04"), []);
  check("one changed on both sides is kept and reported", [
    weights("2026-10-02"),
    again.store.getStatus().conflicts.map((c) => [c.recordId, (c.other as { weight: number }).weight]),
  ], [[95], [["workout/2026-10-02", 115]]]);
  check("water from both counts", again.store.view("food")["2026-10-01"].water, 1000);
  check("an exercise it deleted is archived, not lost", again.store.view("doc").exercises.map((e) => [e.id, e.archived]), [["cx-sled", true]]);
  const third = await start(changed, backend);
  check("and all of it only once", [third.store.view("food")["2026-10-01"].water, third.store.getStatus().conflicts], [1000, []]);
}

{
  // Two tabs opened together after the update.
  const saved: Saved = { "ironlog.food.v1": { foods: [], days: { "2026-10-01": { entries: [], water: 500, bw: null, cans: 0 } }, goal: {}, removedFoods: [] } };
  const backend = new MemoryBackend();
  const [one, two] = await Promise.all([start(saved, backend), start(saved, backend)]);
  check("two tabs starting at once copy the water once", [one, two].map((t) => t.store.view("food")["2026-10-01"].water), [500, 500]);
}

{
  const { store, damaged } = await start({ "ironlog.days": "{\"2026-10-01\":{", "ironlog.maxes": { squat: 100 } });
  check("unreadable text is named, and does not take the rest with it", [damaged, store.view("doc").maxes.squat], [["ironlog.days"], 100]);
}

{
  const backend = new MemoryBackend();
  backend.full = true;
  const { store, ok } = await start({ "ironlog.days": { "2026-10-01": NEW_DAY } }, backend);
  check("with no room to copy, the history still shows", [ok, store.view("workout")["2026-10-01"].sets.length], [false, 1]);
  check("and is not listed as the user's unsaved work", [store.getStatus().unsaved, store.getStatus().copyFailed], [[], true]);
  backend.full = false;
  // An edit made in the meantime starts from the copied day, not from nothing.
  store.update<DayLog>("workout/2026-10-01", (d) => ({ ...d, rating: 3 }));
  await store.flush();
  backend.full = false;
  check("and is copied once there is room", [await store.flush(), (backend.records.get("workout/2026-10-01")?.value as DayLog | undefined)?.sets.length, store.view("workout")["2026-10-01"].rating], [true, 1, 3]);
}

{
  // Workouts cleared before the copy ever went through.
  const saved: Saved = { "ironlog.days": { "2026-10-01": NEW_DAY }, "ironlog.maxes": { squat: 180, bench: null, deadlift: null } };
  const backend = new MemoryBackend();
  await backend.commit("all", (latest) => ({ put: [noteHandled(latest, OLD_KEYS.workouts, reader(saved))] }));
  const { store } = await start(saved, backend);
  check("cleared workouts stay cleared, the rest is still copied", [Object.keys(store.view("workout")), store.view("doc").maxes.squat], [[], 180]);
}

{
  // Backed up from the crash screen while the copy could not be written.
  const saved: Saved = {
    "ironlog.days": { "2026-10-01": NEW_DAY },
    "ironlog.food.v1": { foods: [], days: { "2026-10-01": { entries: [], water: 500, bw: null, cans: 0 } }, goal: {}, removedFoods: [] },
  };
  const backend = new MemoryBackend();
  backend.full = true;
  const { store, read } = await start(saved, backend);
  store.update<DayLog>("workout/2026-10-01", (d) => ({ ...d, sets: [] }));
  store.update<FoodDay>("food/2026-10-01", (d) => ({ ...d, water: 750 }));
  const records = [...store.overlay(await backend.readAll())].map(([id, value]) => ({ id, value }));
  const file = readBackup(JSON.stringify(buildBackup(records, [], read)));
  if (!file.ok) throw new Error(file.error);

  // Restored on another device, old keys included, and started again there.
  const target = new MemoryBackend();
  const other = await RecordStore.open(target);
  await other.mergeIn(file.records);
  await other.writeMeta("copied", file.meta.copied);
  const again = await start(saved, target);
  check("such a backup does not copy the old data twice", [
    again.store.view("workout")["2026-10-01"].sets.length, again.store.view("food")["2026-10-01"].water,
  ], [0, 750]);
}

{
  const { damaged, store } = await start({ "ironlog.days": { "2026-10-01": { ...NEW_DAY, sets: [NEW_DAY.sets[0], { weight: 80, reps: 5 }] }, "2026-10-02": NEW_DAY } });
  check("a day that copies only in part is reported", [damaged, store.view("workout")["2026-10-01"].sets.length], [["workout/2026-10-01"], 1]);
}

{
  // Notes of the wrong shape, as an edited backup could bring in.
  const saved: Saved = { "ironlog.days": { "2026-10-01": NEW_DAY } };
  for (const value of [{}, null, "x", { signature: "s", source: { "ironlog.days": 5 } }]) {
    const backend = new MemoryBackend();
    backend.records.set("meta/copied", { id: "meta/copied", rev: "r", value });
    const { store, ok } = await start(saved, backend);
    check("a malformed note does not stop the store from opening", [ok, store.view("workout")["2026-10-01"]?.sets.length], [true, 1]);
  }
}

// --- the original build's data, imported when asked ----------------------------

{
  // Exercise edits alone still get the banner, so the summary can say they stayed behind.
  const { store, read } = await start({ "ironlog.overrides": { "def-squat": { belt: false } } });
  check("exercise edits alone offer an import", migrationAvailable(store, read), true);
  const report = await runMigration(store, read);
  check("and the summary names them", [report.ran, report.leftBehind], [true, ["edits to 1 built-in exercise"]]);
}

{
  // The original build's custom exercise has the id of a different one here.
  const old: Saved = {
    "ironlog.custom": [{ id: "cx-rdl", name: "R.D.L.", group: "Other", custom: true }],
    "ironlog.days": { "2025-06-01": { entries: ["R.D.L.", "My RDL"].map((exerciseName, i) => ({ id: `m${i}`, groupId: "g", exerciseName, weight: 50, reps: 5, unit: "kg" })) } },
  };
  const backend = new MemoryBackend();
  backend.records.set("doc/exercises", { id: "doc/exercises", rev: "r", value: [{ id: "cx-rdl", name: "My RDL", group: "Other", isCustom: true }] });
  backend.records.set("meta/copied", { id: "meta/copied", rev: "r", value: { signature: "", source: { "ironlog.custom": JSON.stringify(old["ironlog.custom"]) } } });
  const { store, read } = await start(old, backend);
  await runMigration(store, read);
  const nameOf = (id: string) => store.view("doc").exercises.find((e) => e.id === id)?.name;
  check("imported sets go to the exercise they name", store.view("workout")["2025-06-01"].sets.map((x) => nameOf(x.exerciseId)), ["R.D.L.", "My RDL"]);
}

{
  const { store, read, backend } = await start(LEGACY);
  check("legacy data offers an import", migrationAvailable(store, read), true);
  check("until then its pounds are not shown as kilograms", store.view("doc").maxes.squat, null);

  // Put the import off and carry on, on the same dates.
  store.update<DayLog>("workout/2025-06-01", (d) => ({ ...d, notesOn: true, rating: 2 }));
  store.update<FoodGoals>("doc/goals", (g) => ({ ...g, kcal: 2200 }));
  store.update<FoodDay>("food/2025-06-01", (d) => ({ ...d, water: 250 }));
  await store.flush();

  const again = await start(LEGACY, backend);
  check("the offer is still there after a restart", migrationAvailable(again.store, read), true);

  // The first try runs out of room, the second is cut off before it is marked done.
  backend.full = true;
  const refused = await runMigration(again.store, read);
  check("a refused import says why and changes nothing", [refused.ran, refused.reason, again.store.view("workout")["2025-06-01"].sets.length], [false, "QuotaExceededError", 0]);
  backend.full = false;

  const report = await runMigration(again.store, read);
  backend.records.delete("meta/legacy-import");
  const retry = await start(LEGACY, backend);
  const repeated = await runMigration(retry.store, read);
  check("an interrupted import can run again", [report.ran, repeated.ran], [true, true]);

  const s = retry.store;
  const day = s.view("workout")["2025-06-01"];
  check("without doubling anything", day.sets.map((x) => x.id), ["a", "b", "c", "f", "g", "h"]);
  check("report counts", [report.days, report.sets, report.foodDays, report.foodEntries, report.maxes], [1, 6, 2, 2, true]);
  check("missing names and missing reps are told apart", [report.skippedUnnamed, report.skippedNoReps], [1, 1]);
  check("unknown names become custom exercises", [report.createdExercises, repeated.createdExercises], [["Zercher Squat"], []]);
  check("what has nowhere to go is named", report.leftBehind, [
    "1 body-fat reading",
    // Two cans came across, and the old default counted 2 g of carbs each.
    "the old can settings (10 kcal and 2 g carbs a can; cans now count 10 kcal and no carbs)",
  ]);

  check("names map onto library ids", day.sets.map((x) => x.exerciseId), [
    "def-squat", "def-pull-up", "cx-zercher-squat", "def-deadlift", "def-rdl", "def-split-squat",
  ]);
  check("capitalised stances come across", day.sets.map((x) => x.stance ?? null), [null, null, null, "sumo", "conventional", null]);
  check("a set marked as timed stays timed", day.sets.map((x) => x.measure), ["reps", "reps", "reps", "reps", "reps", "seconds"]);
  check("a null weight imports as bodyweight, and lb converts", [day.sets[1].weight, day.sets[2].weight], [0, 61.23]);
  check("intensity and gear map", [day.sets[0].intensityType, day.sets[0].intensityValue, day.sets[0].beltless, day.sets[0].kneeGear], ["rpe", 8, true, "Wraps"]);
  check("session times and notes fill the blanks", [day.sessionStart, day.sessionEnd, day.notes], ["17:00", "18:15", "felt strong"]);
  check("what was entered since is kept", [day.rating, s.view("doc").goals.kcal, s.view("food")["2025-06-01"].water], [2, 2200, 250]);
  check("and each disagreement is reported", report.conflicts, [
    "Workout on Jun 1, 2025: the session rating",
    "Food on Jun 1, 2025: water",
    "Food goals: kcal",
  ]);
  check("a day already in the new shape is untouched", s.view("workout")["2026-10-01"].sets.map((x) => x.id), ["n1"]);
  check("both custom exercises are in the library", s.view("doc").exercises.map((e) => [e.id, e.timed === true]).sort(), [["cx-zercher-squat", false], ["k3j2", true]]);
  check("maxes convert from lb to kg", s.view("doc").maxes, { squat: 102.06, bench: null, deadlift: 226.8 });

  const food = s.view("food");
  check("food entries come across", food["2025-06-01"].entries.map((e) => [e.name, e.unit]), [["Potatoes", "g"], ["Milk", "floz"]]);
  check("cans and bodyweight come from extra.byDay", [food["2025-06-01"].cans, food["2025-06-01"].bw, food["2025-06-02"].water], [2, 82.5, 500]);
  check("the water goal comes from extra.water", [s.view("doc").goals.protein, s.view("doc").goals.water], [180, 3000]);
  check("an edited built-in becomes a custom food", s.view("doc").foods.map((f) => [f.id, f.kcal]), [["cf-potatoes", 80]]);
  check("and the original is hidden", s.view("doc").removedFoods, ["df-potatoes"]);
  check("once done it is not offered again", [migrationAvailable(s, read), (await runMigration(s, read)).ran], [false, false]);

  // --- backups -----------------------------------------------------------------
  const file = readBackup(JSON.stringify(buildBackup(s.snapshot(), s.unreadable(), read)));
  if (!file.ok) throw new Error(file.error);
  const fresh = await RecordStore.open(new MemoryBackend());
  await fresh.mergeIn(file.records);
  check("a backup restores to the same data", [fresh.view("workout"), fresh.view("doc").foods].map((v) => JSON.stringify(v).length), [s.view("workout"), s.view("doc").foods].map((v) => JSON.stringify(v).length));
  check("and carries the old keys as they were", file.originals["ironlog.days"], JSON.stringify(LEGACY_DAYS));
  check("other files are refused", [readBackup("nope").ok, readBackup("{}").ok, readBackup('{"app":"ironlog","format":2,"records":[]}').ok], [false, false, false]);
}

{
  // The previous release marked the import done but skipped the food whenever
  // any new food data existed.
  const after: Saved = {
    ...LEGACY,
    "ironlog.migrated.v1": "2026-09-01",
    "ironlog.days": { "2026-10-01": NEW_DAY },
    "ironlog.maxes": { squat: 100, bench: null, deadlift: null },
    "ironlog.food.v1": { foods: [], days: {}, goal: { kcal: 2000 }, removedFoods: [] },
  };
  const { store, read } = await start(after);
  check("a skipped food journal is offered again", migrationAvailable(store, read), true);
  const report = await runMigration(store, read);
  check("and only the food is imported", [report.days, report.foodDays, store.view("doc").maxes.squat, store.view("doc").goals.kcal], [0, 2, 100, 2000]);

  const done = { ...after, "ironlog.food.v1": { days: { "2025-06-01": { entries: [{ id: "e1", foodId: "", name: "Potatoes", qty: 200 }], water: 0 } } } };
  const other = await start(done);
  check("one that did come across is not", migrationAvailable(other.store, other.read), false);

  // No days in it at all.
  const pantry = { foods: [{ id: "k9", name: "Kefir", cat: "Other", type: "liquid", kcal: 50, fat: 2, carbs: 4, fiber: 0, protein: 3 }], days: {}, goal: { protein: 180 } };
  const quiet = await start({ ...after, "macroJournal.v1": pantry });
  check("a skipped pantry is offered too", migrationAvailable(quiet.store, quiet.read), true);
  await runMigration(quiet.store, quiet.read);
  check("and arrives", [quiet.store.view("doc").foods.map((f) => f.name), quiet.store.view("doc").goals.protein, quiet.store.view("doc").goals.kcal], [["Kefir"], 180, 2000]);
  const sameGoal = await start({ ...after, "macroJournal.v1": pantry, "ironlog.food.v1": { foods: [], days: {}, goal: { protein: 180 }, removedFoods: [] } });
  check("a target that happens to match does not hide a pantry", migrationAvailable(sameGoal.store, sameGoal.read), true);
  const had = await start({ ...after, "macroJournal.v1": pantry, "ironlog.food.v1": { foods: pantry.foods, days: {}, goal: {}, removedFoods: [] } });
  check("but not when it came across", migrationAvailable(had.store, had.read), false);

  // 1500 ml here as well, by coincidence, but none of the food.
  const coincidence = await start({ ...after, "ironlog.food.v1": { foods: [], days: { "2025-06-01": { entries: [], water: 1500, bw: null, cans: 0 } }, goal: {}, removedFoods: [] } });
  check("a matching glass of water does not hide missing meals", migrationAvailable(coincidence.store, coincidence.read), true);
}
