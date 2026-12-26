import { fillIn, merge3, setAt } from "./merge.ts";
import { GENERATION, MemoryBackend, RecordStore, UncheckedError, newGeneration, sectionOf } from "./records.ts";
import type { Channel, Stash, StashedEdit } from "./records.ts";
import type { DayLog, Exercise, SetEntry } from "./types.ts";
import type { Food, FoodDay, FoodGoals } from "./food.ts";
import { newExerciseId } from "./library.ts";
import { check } from "./testing.ts";

const set = (id: string, over: Partial<SetEntry> = {}): SetEntry => ({
  id, groupId: "g", exerciseId: "def-squat", weight: 100, reps: 5, intensityType: "none", intensityValue: null, ...over,
});

const conflictsOf = (base: unknown, mine: unknown, theirs: unknown, tallies: string[] = []) => {
  const paths: string[] = [];
  const value = merge3(base, mine, theirs, (path) => paths.push(path.join(".")), new Set(tallies));
  return [value, paths];
};

// --- merging -----------------------------------------------------------------

check("only mine changed", conflictsOf({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 1 }), [{ a: 2, b: 1 }, []]);
check("different fields both survive", conflictsOf({ a: 1, b: 1 }, { a: 2, b: 1 }, { a: 1, b: 3 }), [{ a: 2, b: 3 }, []]);
check("the same field twice is a conflict, mine kept", conflictsOf({ a: "x" }, { a: "y" }, { a: "z" }), [{ a: "y" }, ["a"]]);
check("water taps add up", conflictsOf({ water: 500 }, { water: 750 }, { water: 1000 }, ["water"]), [{ water: 1250 }, []]);
check("even identical ones", conflictsOf({ water: 0 }, { water: 250 }, { water: 250 }, ["water"]), [{ water: 500 }, []]);
check("a target set twice does not", conflictsOf({ water: 2000 }, { water: 2500 }, { water: 2500 }), [{ water: 2500 }, []]);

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

const drink = (s: RecordStore, ml = 250) => s.update<FoodDay>(`food/${DAY}`, (d) => ({ ...d, water: d.water + ml }));
const water = (s: RecordStore) => s.view("food")[DAY]?.water ?? 0;

{
  const backend = new MemoryBackend();
  const join = hub();
  const one = await RecordStore.open(backend, { channel: join() });
  const two = await RecordStore.open(backend, { channel: join() });
  drink(one);
  drink(two);
  await Promise.all([one.flush(), two.flush()]);
  await settle();
  check("the same tap in two tabs counts twice", [water(one), water(two)], [500, 500]);

  const goal = (s: RecordStore) => s.update<FoodGoals>("doc/goals", (g) => ({ ...g, water: 2500 }));
  goal(one);
  goal(two);
  await Promise.all([one.flush(), two.flush()]);
  await settle();
  check("the same target does not", one.view("doc").goals.water, 2500);
}

/** What localStorage and its locks do between tabs: an edit is up for taking only once its tab has closed. */
function shelf() {
  const kept = new Map<string, StashedEdit[]>();
  const open = new Set<string>();
  const waiting: { tab: string; take: () => void }[] = [];
  let count = 0;
  return {
    kept,
    close(tab: string) {
      open.delete(tab);
      for (const w of waiting.splice(0)) if (w.tab === tab) w.take();
    },
    /** Without locks no tab can tell whether another is still open, and takes everything. */
    join(locks = true): Stash {
      const tab = `t${++count}`;
      const taken: string[] = [];
      open.add(tab);
      return {
        tab,
        async take(late) {
          for (const other of kept.keys()) {
            const take = () => {
              taken.push(other);
              return structuredClone(kept.get(other) ?? []);
            };
            if (locks && open.has(other)) waiting.push({ tab: other, take: () => late(take()) });
            else take();
          }
          return taken.flatMap((other) => structuredClone(kept.get(other)!));
        },
        save(edits) {
          for (const other of taken.splice(0)) kept.delete(other);
          if (edits.length > 0) kept.set(tab, structuredClone(edits));
          else kept.delete(tab);
        },
      };
    },
  };
}

{
  const backend = new MemoryBackend();
  const between = shelf();
  const one = await RecordStore.open(backend, { stash: between.join() });
  backend.full = true;
  drink(one);
  // Past every retry, so nothing of it is saved.
  await settle();
  check("the edit is only put aside", [backend.records.size, between.kept.get("t1")?.length], [0, 1]);
  backend.full = false;

  const two = await RecordStore.open(backend, { stash: between.join() });
  drink(two);
  await two.flush();
  check("an edit an open tab still has to save is left to it", water(two), 250);
  await one.flush();
  check("so it is added once", [water(one), water(await RecordStore.open(backend))], [500, 500]);
}

{
  // Closed while its write was on the way: the write lands, the copy put aside stays.
  const backend = new MemoryBackend();
  const between = shelf();
  const one = await RecordStore.open(backend, { stash: between.join() });
  drink(one);
  const writing = one.flush();
  await Promise.resolve();
  await Promise.resolve();
  drink(one, 100);
  one.stashPending();
  const left = structuredClone(between.kept.get("t1")!);
  await writing;
  const partly = structuredClone(backend.records);

  // Everything landed.
  between.kept.set("t1", left);
  between.close("t1");
  check("an edit that was saved after all is not repeated", water(await RecordStore.open(backend, { stash: between.join() })), 350);

  // Only the first of the two did.
  const half = new MemoryBackend();
  half.records = partly;
  const record = half.records.get(`food/${DAY}`)!;
  record.seen = { t1: left[0].sent?.edit ?? 0 };
  record.value = left[0].sent?.value;
  between.kept.clear();
  between.kept.set("t1", left);
  const next = await RecordStore.open(half, { stash: between.join() });
  check("and one that was half saved gets the other half", [left[0].sent !== undefined, water(next)], [true, 350]);
}

{
  const backend = new MemoryBackend();
  const between = shelf();
  const one = await RecordStore.open(backend, { stash: between.join() });
  backend.full = true;
  drink(one);
  // Past every retry, so nothing of it is saved.
  await settle();
  check("the edit is only put aside", [backend.records.size, between.kept.get("t1")?.length], [0, 1]);
  backend.full = false;
  const two = await RecordStore.open(backend, { stash: between.join() });
  between.close("t1");
  await settle();
  check("what a tab leaves when it closes is picked up by one still open", [water(two), between.kept.size], [250, 0]);
}

{
  const backend = new MemoryBackend();
  const first = await RecordStore.open(backend);
  addSet(first, DAY, set("a"));
  drink(first, 500);
  await first.flush();

  backend.down = true;
  const between = shelf();
  const store = await RecordStore.open(backend, { stash: between.join() });
  await settle();
  check("a database that will not open is reported", [store.getStatus().unopened, store.getStatus().error], [true, "The browser's database did not respond."]);
  addSet(store, DAY, set("b"));
  drink(store);
  await store.flush();
  check("edits made meanwhile are put aside", between.kept.get("t1")?.map((e) => e.id).sort(), [`food/${DAY}`, `workout/${DAY}`]);

  between.close("t1");
  const later = await RecordStore.open(backend, { stash: between.join() });
  drink(later);
  await later.flush();
  check("and the next session shows them though it cannot open either", water(later), 500);
  backend.down = false;
  check("trying again reads the log", await later.flush(), true);
  check("and adds every edit to it once", [workout(later, DAY).sets.map((s) => s.id), water(later)], [["a", "b"], 1000]);
  check("with nothing left to report", [later.getStatus().unopened, later.getStatus().error, later.getStatus().unsaved, between.kept.size], [false, null, [], 0]);
}

{
  // One id, two exercises: made on two devices from names that shorten alike.
  const named = (id: string, name: string) => ({ id, name, group: "Other", isCustom: true });
  const backend = new MemoryBackend();
  const store = await RecordStore.open(backend);
  store.update<Exercise[]>("doc/exercises", () => [named("cx-rdl", "RDL"), named("cx-sled", "Sled")]);
  addSet(store, DAY, set("a", { exerciseId: "cx-rdl" }));
  await store.flush();
  const backup = [
    { id: "doc/exercises", value: [named("cx-rdl", "R.D.L."), named("cx-sled", "sled")] },
    { id: "workout/2026-09-01", value: { sets: [set("x", { exerciseId: "cx-rdl" }), set("y", { exerciseId: "cx-sled" })] } },
  ];
  await store.mergeIn(backup);
  await store.mergeIn(backup);
  const exercises = store.view("doc").exercises;
  const nameOf = (entry: SetEntry) => exercises.find((e) => e.id === entry.exerciseId)?.name;
  check("sets from a backup stay with their own exercise", [
    exercises.map((e) => e.name).sort(),
    workout(store, DAY).sets.map(nameOf),
    workout(store, "2026-09-01").sets.map(nameOf),
  ], [["R.D.L.", "RDL", "Sled"], ["RDL"], ["R.D.L.", "Sled"]]);

  // The other way round: one exercise, added on two devices.
  await store.mergeIn([
    { id: "doc/exercises", value: [named("cx-sled-k2m4p6", "Sled")] },
    { id: "workout/2026-09-02", value: { sets: [set("z", { exerciseId: "cx-sled-k2m4p6" })] } },
  ]);
  check("an exercise both devices have keeps one history", [store.view("doc").exercises.length, workout(store, "2026-09-02").sets[0].exerciseId], [3, "cx-sled"]);

  // Same name, but there it is held for time. Older sets do not say so themselves.
  await store.mergeIn([
    { id: "doc/exercises", value: [{ ...named("cx-hold", "sled"), timed: true }] },
    { id: "workout/2026-09-03", value: { sets: [set("h", { exerciseId: "cx-hold", weight: 20, reps: 60 })] } },
  ]);
  const held = workout(store, "2026-09-03").sets[0];
  check("seconds stay seconds under an exercise that counts reps", [held.exerciseId, held.measure], ["cx-sled", "seconds"]);

  // Sets here whose exercise an earlier version deleted.
  const orphan = "cx-press";
  addSet(store, "2026-08-01", set("o", { exerciseId: orphan, weight: 50 }));
  await store.flush();
  const press = { ...named(orphan, "Press"), timed: true };
  await store.mergeIn([{ id: "doc/exercises", value: [press] }, { id: "workout/2026-08-02", value: { sets: [set("p", { exerciseId: orphan })] } }]);
  const joined = workout(store, "2026-08-02").sets[0].exerciseId;
  check("sets without an exercise are not given to a stranger", [
    workout(store, "2026-08-01").sets[0].exerciseId, joined === orphan, store.view("doc").exercises.find((e) => e.id === joined)?.name,
  ], [orphan, false, "Press"]);

  // The same the other way: their exercise is gone, and its id is somebody else's here.
  store.update<Exercise[]>("doc/exercises", (list) => [...list, { ...named("cx-row", "Row machine"), timed: true }]);
  const theirs = [{ id: "workout/2026-08-03", value: { sets: [set("q", { exerciseId: "cx-row" })] } }];
  await store.mergeIn(theirs);
  await store.mergeIn(theirs);
  const lost = workout(store, "2026-08-03").sets;
  check("nor are arriving ones", [lost.length, lost[0].exerciseId !== "cx-row", store.view("doc").exercises.some((e) => e.id === lost[0].exerciseId)], [1, true, false]);

  // Cleared from the crash screen, then restored from a backup of the same log.
  const whole = structuredClone(store.snapshot());
  store.update<Exercise[]>("doc/exercises", () => []);
  await store.mergeIn(whole);
  check("but a log's own backup gives them back", workout(store, "2026-08-02").sets[0].exerciseId === joined && store.view("doc").exercises.some((e) => e.id === joined), true);
  check("names that shorten alike get their own ids", newExerciseId("RDL", [], {}) === newExerciseId("R.D.L.", [], {}), false);
}

{
  const backend = new MemoryBackend();
  const between = shelf();
  const store = await RecordStore.open(backend, { stash: between.join() });
  addSet(store, DAY, set("a"));
  await store.flush();

  backend.full = true;
  addSet(store, DAY, set("b"));
  check("a refused write says so", await store.flush(), false);
  check("the edit stays on screen, listed as unsaved", [workout(store, DAY).sets.length, store.getStatus().unsaved], [2, [`workout/${DAY}`]]);
  check("and is put aside", between.kept.get("t1")?.map((e) => e.id), [`workout/${DAY}`]);

  between.close("t1");
  const next = await RecordStore.open(backend, { stash: between.join() });
  check("the next session still has it", workout(next, DAY).sets.map((s) => s.id), ["a", "b"]);

  backend.full = false;
  check("a retry saves it", await next.flush(), true);
  check("and clears the list and the stash", [next.getStatus().unsaved, between.kept.size], [[], 0]);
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
  check("which a backup carries, now and after a restart", [
    store.unreadable(), (await RecordStore.open(backend)).unreadable(),
  ], [[{ id: `quarantine/workout/${DAY}/r1`, value: broken }], [{ id: `quarantine/workout/${DAY}/r1`, value: broken }]]);
}

{
  const backend = new MemoryBackend();
  const store = await RecordStore.open(backend);
  addSet(store, DAY, set("a"));
  await store.flush();
  // Saved by another tab, which this one has not heard from.
  const other = await RecordStore.open(backend);
  addSet(other, "2026-10-04", set("b"));
  await other.flush();
  await store.replaceAll([{ id: "workout/2026-10-05", value: { sets: [set("z")] } }]);
  check("replacing swaps everything", Object.keys(store.view("workout")), ["2026-10-05"]);
  check("days this tab had not heard of included", Object.keys((await RecordStore.open(backend)).view("workout")), ["2026-10-05"]);
  backend.full = true;
  const failed = await store.replaceAll([]).then(() => false, () => true);
  check("a failed replace changes nothing", [failed, Object.keys(store.view("workout"))], [true, ["2026-10-05"]]);
}

{
  // Replaced while another tab, and one already closed, still had edits to save.
  const backend = new MemoryBackend();
  const between = shelf();
  const join = hub();
  const closed = await RecordStore.open(backend, { stash: between.join() });
  const waiting = await RecordStore.open(backend, { stash: between.join(), channel: join() });
  backend.full = true;
  drink(closed);
  drink(waiting);
  await settle();
  backend.full = false;
  const store = await RecordStore.open(backend, { channel: join() });
  await store.replaceAll([{ id: "workout/2026-10-05", value: { sets: [set("z")] } }]);
  await settle();
  between.close("t1");
  await waiting.flush();
  const later = await RecordStore.open(backend, { stash: between.join() });
  await later.flush();
  check("edits made to what was replaced do not come back", [
    Object.keys(waiting.view("food")), Object.keys(later.view("food")), Object.keys(later.view("workout")), waiting.getStatus().unsaved,
  ], [[], [], ["2026-10-05"], []]);
  drink(waiting);
  await waiting.flush();
  check("edits made after it are saved", water(await RecordStore.open(backend)), 250);
}

{
  // Two tabs that never hear from each other, so each only sees the database.
  const backend = new MemoryBackend();
  const note = (s: RecordStore, notes: string) => s.update<DayLog>(`workout/${DAY}`, (d) => ({ ...d, notes }));
  const one = await RecordStore.open(backend);
  const two = await RecordStore.open(backend);
  note(two, "theirs");
  await two.flush();
  one.update<DayLog>(`workout/${DAY}`, (d) => ({ ...d, rating: 4 }));
  const writing = one.flush();
  await Promise.resolve();
  await Promise.resolve();
  note(one, "mine");
  await writing;
  check("a clash with something typed during a save is reported", [
    workout(one, DAY).notes, workout(one, DAY).rating, one.getStatus().conflicts.map((c) => [c.path, c.other]),
  ], ["mine", 4, [[["notes"], "theirs"]]]);

  drink(two);
  await two.flush();
  note(two, "newer");
  await two.flush();
  backend.full = true;
  drink(one, 100);
  await one.flush();
  const rescued = one.overlay(await backend.readAll());
  check("a rescue takes what others saved, plus what is unsaved here", [
    (rescued.get(`workout/${DAY}`) as DayLog).notes, (rescued.get(`food/${DAY}`) as FoodDay).water,
  ], ["newer", 350]);
}

{
  const backend = new MemoryBackend();
  const store = await RecordStore.open(backend);
  backend.read = () => Promise.reject(new Error("gone"));
  const cause = await store.mergeIn([{ id: `workout/${DAY}`, value: { sets: [set("a")] } }]).catch((e: unknown) => e);
  check("a restore that cannot be checked is not called a failed one", [cause instanceof UncheckedError, backend.records.has(`workout/${DAY}`)], [true, true]);
  await store.flush();
  check("and shows once the database reads again", [workout(store, DAY).sets.length, store.getStatus().error], [1, null]);
}

{
  // Only the workouts are cleared, from the crash screen of another tab.
  const backend = new MemoryBackend();
  const store = await RecordStore.open(backend);
  backend.full = true;
  addSet(store, DAY, set("a"));
  drink(store);
  await settle();
  backend.full = false;
  await backend.commit("all", (latest) => ({
    remove: [...latest.keys()].filter((id) => sectionOf(id) === "workouts"),
    put: [newGeneration(latest.get(GENERATION), ["workouts"])],
  }));
  await store.flush();
  check("clearing one section drops only its waiting edits", [
    Object.keys(store.view("workout")), water(store), backend.records.has(`workout/${DAY}`), store.getStatus().unsaved,
  ], [[], 250, false, []]);
}

{
  // The write landed as the tab closed, and the next one cannot open the database until it crashes.
  const backend = new MemoryBackend();
  const between = shelf();
  const one = await RecordStore.open(backend, { stash: between.join() });
  drink(one);
  one.stashPending();
  const left = structuredClone(between.kept.get("t1")!);
  await one.flush();
  between.kept.set("t1", left);
  between.close("t1");
  backend.down = true;
  const two = await RecordStore.open(backend, { stash: between.join() });
  drink(two, 100);
  await settle();
  backend.down = false;
  const saved = two.overlay(await backend.readAll()).get(`food/${DAY}`) as FoodDay;
  check("a rescue does not repeat an edit that was saved", saved.water, 350);
}

{
  // No locks: a second tab takes over what the first is still trying to save.
  const backend = new MemoryBackend();
  const between = shelf();
  const one = await RecordStore.open(backend, { stash: between.join(false) });
  backend.full = true;
  drink(one);
  await settle();
  backend.full = false;
  const two = await RecordStore.open(backend, { stash: between.join(false) });
  await two.flush();
  drink(one, 100);
  await one.flush();
  check("an edit another tab saved for this one is not added again", [water(one), water(await RecordStore.open(backend))], [350, 350]);
  await one.flush();
  drink(one, 50);
  await one.flush();
  check("nor is anything after it", water(one), 400);
}

{
  // No locks, and two tabs opened at once: both find the same leftover.
  const backend = new MemoryBackend();
  const between = shelf();
  const gone = await RecordStore.open(backend, { stash: between.join(false) });
  backend.full = true;
  drink(gone);
  await settle();
  const [one, two] = await Promise.all([1, 2].map(() => RecordStore.open(backend, { stash: between.join(false) })));
  await settle();
  drink(two, 100);
  await settle();
  backend.full = false;
  await one.flush();
  await two.flush();
  check("a leftover two tabs found is added once", water(await RecordStore.open(backend)), 350);
}

{
  const backend = new MemoryBackend();
  const odd = { sets: [{ ...set("a"), kneeGear: { a: 1 }, straps: "yes", stance: null }] };
  backend.records.set(`workout/${DAY}`, { id: `workout/${DAY}`, rev: "r1", value: odd });
  backend.records.set("workout/2026-10-02", { id: "workout/2026-10-02", rev: "r2", value: { sets: [{ ...set("b"), kneeGear: "Wraps", stance: null }] } });
  const store = await RecordStore.open(backend);
  const [first] = workout(store, DAY).sets;
  check("a value of the wrong kind is left out and its original kept", [first.kneeGear ?? null, first.straps ?? null, store.getStatus().damaged, store.unreadable().length], [null, null, [`workout/${DAY}`], 1]);
  check("good gear stays", workout(store, "2026-10-02").sets[0].kneeGear, "Wraps");
}

{
  // Typed and cleared again while the first of the two was being written.
  const backend = new MemoryBackend();
  const between = shelf();
  const note = (s: RecordStore, notes: string) => s.update<DayLog>(`workout/${DAY}`, (d) => ({ ...d, notes }));
  const one = await RecordStore.open(backend, { stash: between.join() });
  addSet(one, DAY, set("a"));
  await one.flush();
  note(one, "typo");
  const writing = one.flush();
  await Promise.resolve();
  await Promise.resolve();
  note(one, "");
  one.stashPending();
  const left = structuredClone(between.kept.get("t1") ?? []);
  const landed = structuredClone(backend.records);
  await writing;
  check("clearing a note is put aside while the note is on its way in", left.length, 1);

  // Closed right there: only the first write landed.
  const record = landed.get(`workout/${DAY}`)!;
  record.value = left[0].sent?.value;
  record.seen = { t1: left[0].sent?.edit ?? 0 };
  const half = new MemoryBackend();
  half.records = landed;
  between.kept.set("t1", left);
  between.close("t1");
  check("so the note does not come back", workout(await RecordStore.open(half, { stash: between.join() }), DAY).notes, "");
}

{
  const backend = new MemoryBackend();
  const note = (s: RecordStore, notes: string) => s.update<DayLog>(`workout/${DAY}`, (d) => ({ ...d, notes }));
  const one = await RecordStore.open(backend);
  const two = await RecordStore.open(backend);
  note(two, "B");
  await two.flush();
  note(one, "A");
  await one.flush();
  await two.reload([`workout/${DAY}`]);
  note(two, "C");
  await two.flush();
  await one.reload([`workout/${DAY}`]);
  check("a conflict offers what is there now", one.getStatus().conflicts.map((c) => [c.kept, c.other]), [["C", "B"]]);
  note(one, "B");
  check("and is over once both sides agree", one.getStatus().conflicts, []);
}

{
  const damaged = async (id: string, value: unknown) => {
    const backend = new MemoryBackend();
    backend.records.set(id, { id, rev: "r", value });
    return (await RecordStore.open(backend)).getStatus().damaged.length === 1;
  };
  const entry = { id: "e", foodId: "f", name: "Rice", type: "solid", qty: 100, unit: "g", kcal: 360, fat: 1, carbs: 79, fiber: 1, protein: 7 };
  check("anything normalising would lose is noticed", await Promise.all([
    damaged("doc/maxes", { squat: "150" }),
    damaged(`workout/${DAY}`, { sets: [], notes: 5 }),
    damaged(`food/${DAY}`, { entries: [{ ...entry, kcal: "360" }] }),
    damaged("doc/goals", { kcal: "2400" }),
  ]), [true, true, true, true]);
  check("what is merely unset, unknown or repeated is not", await Promise.all([
    damaged("doc/maxes", { squat: 0, bench: null }),
    damaged(`workout/${DAY}`, { sets: [set("a"), set("a")], rating: null, colour: "red" }),
    damaged(`food/${DAY}`, { entries: [entry], water: 0 }),
    damaged("doc/exercises", [{ id: "x", name: "X", group: "Other", isCustom: false, straps: true }]),
  ]), [false, false, false, false]);
}

{
  const food = (id: string, name: string, kcal: number): Food => ({ id, name, cat: "Other", type: "solid", kcal, fat: 0, carbs: 0, fiber: 0, protein: 0 });
  const eaten = (id: string, foodId: string) => ({ id, foodId, name: "Shake", type: "solid" as const, qty: 100, unit: "g" as const, kcal: 1, fat: 0, carbs: 0, fiber: 0, protein: 0 });
  const store = await RecordStore.open(new MemoryBackend());
  store.update<Food[]>("doc/foods", () => [food("cf-shake-banana", "Shake + banana", 90)]);
  const backup = [
    { id: "doc/foods", value: [food("cf-shake-banana", "Shake - banana", 60)] },
    { id: `food/${DAY}`, value: { entries: [eaten("e", "cf-shake-banana")], water: 0, bw: null, cans: 0 } },
  ];
  const { conflicts } = await store.mergeIn(backup);
  await store.mergeIn(backup);
  const { foods } = store.view("doc");
  check("two foods whose names shorten alike both survive a restore", [
    conflicts.length, foods.map((f) => f.kcal).sort(), foods.find((f) => f.id === store.view("food")[DAY].entries[0].foodId)?.kcal,
  ], [0, [60, 90], 60]);
}

{
  // Saved as the tab closed, so there is nothing left to write.
  const backend = new MemoryBackend();
  const between = shelf();
  const one = await RecordStore.open(backend, { stash: between.join() });
  drink(one);
  one.stashPending();
  const left = structuredClone(between.kept.get("t1")!);
  await one.flush();
  between.kept.set("t1", left);
  between.close("t1");
  await RecordStore.open(backend, { stash: between.join() });
  check("a leftover that was saved is cleaned up at once", between.kept.size, 0);
}

{
  const backend = new MemoryBackend();
  backend.records.set(`workout/${DAY}`, { id: `workout/${DAY}`, rev: "r1", value: { sets: [{ weight: 1 }] } });
  const store = await RecordStore.open(backend);
  await backend.commit("all", (latest) => ({ remove: [...latest.keys()], put: [newGeneration(undefined)] }));
  await store.reload([GENERATION]);
  check("what was cleared elsewhere is not kept for a backup", [store.unreadable(), store.getStatus().damaged], [[], []]);
}
