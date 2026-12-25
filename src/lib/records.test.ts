import { fillIn, merge3, setAt } from "./merge.ts";
import { MemoryBackend, RecordStore } from "./records.ts";
import type { Channel, Stash, StashedEdit } from "./records.ts";
import type { DayLog, SetEntry } from "./types.ts";
import type { Food, FoodDay } from "./food.ts";
import { check } from "./testing.ts";

const set = (id: string, over: Partial<SetEntry> = {}): SetEntry => ({
  id, groupId: "g", exerciseId: "def-squat", weight: 100, reps: 5, intensityType: "none", intensityValue: null, ...over,
});

const conflictsOf = (base: unknown, mine: unknown, theirs: unknown) => {
  const paths: string[] = [];
  const value = merge3(base, mine, theirs, (path) => paths.push(path.join(".")));
  return [value, paths];
};

// --- merging -----------------------------------------------------------------

check("only mine changed", conflictsOf({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 1 }), [{ a: 2, b: 1 }, []]);
check("different fields both survive", conflictsOf({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3 }), [{ a: 2, b: 3 }, []]);
check("the same field twice is a conflict, mine kept", conflictsOf({ a: "x" }, { a: "y" }, { a: "z" }), [{ a: "y" }, ["a"]]);
check("water taps add up", conflictsOf({ water: 500 }, { water: 750 }, { water: 1000 }), [{ water: 1250 }, []]);

const ids = (value: unknown) => (value as { id: string }[]).map((e) => e.id);
const [a, b, c] = [{ id: "a", n: 1 }, { id: "b", n: 1 }, { id: "c", n: 1 }];
check("entries added on both sides are kept", ids(conflictsOf([a], [a, b], [a, c])[0]), ["a", "c", "b"]);
check("a deletion sticks when the other side left the entry alone", ids(conflictsOf([a, b], [a], [a, b, c])[0]), ["a", "c"]);
check("a deleted entry the other side edited survives", conflictsOf([a], [], [{ id: "a", n: 2 }]), [[{ id: "a", n: 2 }], []]);
check("the same entry edited twice is a conflict", conflictsOf([a], [{ id: "a", n: 2 }], [{ id: "a", n: 3 }]), [
  [{ id: "a", n: 2 }],
  ["a"],
]);
check("hidden lists merge as sets", conflictsOf(["x", "y"], ["x", "z"], ["x", "y", "w"])[0], ["x", "w", "z"]);

check("a conflict can be settled the other way", setAt({ sets: [a, b] }, ["sets", "a"], { id: "a", n: 9 }), {
  sets: [{ id: "a", n: 9 }, b],
});

const older = { sets: [a, b], notes: "old", rating: 4 };
const newer = { sets: [c, { id: "b", n: 7 }], notes: "", rating: 2 };
const seen: string[] = [];
const filled = fillIn(newer, older, (path) => seen.push(path.join(".")));
check("filling in adds what is missing and keeps what is there", filled, {
  sets: [a, c, { id: "b", n: 7 }], notes: "old", rating: 2,
});
check("and reports where they disagreed", seen, ["sets.b", "rating"]);
check("filling in twice changes nothing", fillIn(filled, older, () => undefined), filled);

// --- the store ---------------------------------------------------------------

/** Connects tabs the way BroadcastChannel does: everyone but the sender hears it, later. */
function hub(): () => Channel {
  const tabs: ((ids: string[]) => void)[] = [];
  return () => {
    let mine: ((ids: string[]) => void) | null = null;
    return {
      post: (changed) => tabs.filter((t) => t !== mine).forEach((t) => setTimeout(() => t(changed), 0)),
      listen: (fn) => {
        mine = fn;
        tabs.push(fn);
      },
    };
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const workout = (s: RecordStore, date: string): DayLog => s.view("workout")[date];
const addSet = (s: RecordStore, date: string, entry: SetEntry) =>
  s.update<DayLog>(`workout/${date}`, (d) => ({ ...d, sets: [...d.sets, entry] }));

const DAY = "2026-10-01";

{
  const backend = new MemoryBackend();
  const store = await RecordStore.open(backend);
  addSet(store, DAY, set("a"));
  check("an edit shows before it is saved", workout(store, DAY).sets.length, 1);
  await store.flush();
  store.update<DayLog>("workout/2026-10-02", (d) => ({ ...d, notes: "x" }));
  const before = backend.records.get(`workout/${DAY}`)!.rev;
  await store.flush();
  check("saving one day leaves the others alone", backend.records.get(`workout/${DAY}`)!.rev, before);
  check("a new session reads it back", workout(await RecordStore.open(backend), DAY).sets.map((s) => s.id), ["a"]);

  // Many keystrokes inside one write become one more write, not one each.
  const commits = backend.commits;
  for (const text of ["h", "he", "hel", "hello"]) store.update<DayLog>(`workout/${DAY}`, (d) => ({ ...d, notes: text }));
  await store.flush();
  check("typing is saved in as few writes as it takes", [workout(store, DAY).notes, backend.commits - commits], ["hello", 1]);

  // A scanned food and its portion.
  store.update<Food[]>("doc/foods", (f) => [...f, { id: "cf-x", name: "X", cat: "Other", type: "solid", kcal: 1, fat: 0, carbs: 0, fiber: 0, protein: 0 }]);
  store.update<FoodDay>(`food/${DAY}`, (d) => ({ ...d, water: 250 }));
  const once = backend.commits;
  await store.flush();
  check("edits made together are one transaction", backend.commits - once, 1);
}

{
  const backend = new MemoryBackend();
  const join = hub();
  const one = await RecordStore.open(backend, { channel: join() });
  const two = await RecordStore.open(backend, { channel: join() });

  // Both edit before either hears from the other.
  addSet(one, DAY, set("a"));
  addSet(two, DAY, set("b"));
  addSet(two, "2026-10-02", set("c"));
  await Promise.all([one.flush(), two.flush()]);
  await settle();
  check("overlapping tabs keep both days and both sets", [
    workout(one, DAY).sets.map((s) => s.id).sort(),
    workout(two, DAY).sets.map((s) => s.id).sort(),
    workout(one, "2026-10-02").sets.length,
  ], [["a", "b"], ["a", "b"], 1]);
  check("with nothing to report", [one.getStatus().conflicts, two.getStatus().conflicts], [[], []]);

  const reweigh = (s: RecordStore, weight: number) =>
    s.update<DayLog>(`workout/${DAY}`, (d) => ({ ...d, sets: d.sets.map((x) => (x.id === "a" ? { ...x, weight } : x)) }));
  reweigh(one, 110);
  reweigh(two, 120);
  await Promise.all([one.flush(), two.flush()]);
  await settle();
  const conflict = [...one.getStatus().conflicts, ...two.getStatus().conflicts];
  check("the same set edited in both tabs is reported once", conflict.map((x) => x.path), [["sets", "a"]]);
  const loser = one.getStatus().conflicts.length > 0 ? one : two;
  const other = (conflict[0].other as SetEntry).weight;
  loser.settle(conflict[0], true);
  await loser.flush();
  await settle();
  check("and can be settled the other way, in both tabs", [
    workout(one, DAY).sets.find((s) => s.id === "a")?.weight,
    workout(two, DAY).sets.find((s) => s.id === "a")?.weight,
    loser.getStatus().conflicts.length,
  ], [other, other, 0]);
}

{
  const backend = new MemoryBackend();
  let stashed: StashedEdit[] = [];
  const stash: Stash = { load: () => stashed, save: (edits) => void (stashed = structuredClone(edits)) };
  const store = await RecordStore.open(backend, { stash });
  addSet(store, DAY, set("a"));
  await store.flush();

  backend.full = true;
  addSet(store, DAY, set("b"));
  check("a refused write says so", await store.flush(), false);
  check("the edit stays on screen, listed as unsaved", [workout(store, DAY).sets.length, store.getStatus().unsaved], [2, [`workout/${DAY}`]]);
  check("and is put aside", stashed.map((e) => e.id), [`workout/${DAY}`]);

  const next = await RecordStore.open(backend, { stash });
  check("the next session still has it", workout(next, DAY).sets.map((s) => s.id), ["a", "b"]);

  backend.full = false;
  check("a retry saves it", await next.flush(), true);
  check("and clears the list and the stash", [next.getStatus().unsaved, stashed], [[], []]);
  check("for good", workout(await RecordStore.open(backend), DAY).sets.map((s) => s.id), ["a", "b"]);
}

{
  const backend = new MemoryBackend();
  const broken = { sets: [set("a"), { weight: 100 }], notes: 5 };
  backend.records.set(`workout/${DAY}`, { id: `workout/${DAY}`, rev: "r1", value: broken });
  const store = await RecordStore.open(backend);
  check("a partly unreadable day shows what it can", [workout(store, DAY).sets.length, store.getStatus().damaged], [1, [`workout/${DAY}`]]);
  addSet(store, DAY, set("b"));
  await store.flush();
  check("and its original is kept before the first write over it", backend.records.get(`quarantine/workout/${DAY}/r1`)?.value, broken);
}

{
  const backend = new MemoryBackend();
  const store = await RecordStore.open(backend);
  addSet(store, DAY, set("a"));
  await store.flush();
  await store.replaceAll([{ id: "workout/2026-10-05", value: { sets: [set("z")] } }]);
  check("replacing swaps everything", Object.keys(store.view("workout")), ["2026-10-05"]);
  backend.full = true;
  const failed = await store.replaceAll([]).then(() => false, () => true);
  check("a failed replace changes nothing", [failed, Object.keys(store.view("workout"))], [true, ["2026-10-05"]]);
}
