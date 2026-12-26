import { useMemo } from "react";
import { useRecords } from "./useRecords";
import { appStore } from "../lib/appStore";
import { buildLibrary, newExerciseId } from "../lib/library";
import type { Exercise } from "../lib/types";

function addExercise(exercise: Omit<Exercise, "id" | "isCustom">) {
  const store = appStore();
  const id = newExerciseId(exercise.name, store.view("doc").exercises, store.view("workout"));
  store.update<Exercise[]>("doc/exercises", (custom) => [...custom, { ...exercise, id, isCustom: true }]);
}

/** Takes an exercise out of the pickers, or puts it back. Its definition is never deleted. */
function setRemoved(id: string, removed: boolean) {
  const store = appStore();
  if (store.view("doc").exercises.some((e) => e.id === id)) {
    store.update<Exercise[]>("doc/exercises", (custom) =>
      custom.map((e) => (e.id === id ? { ...e, archived: removed } : e)),
    );
  } else {
    store.update<string[]>("doc/removedExercises", (ids) => {
      const others = ids.filter((other) => other !== id);
      return removed ? [...others, id] : others;
    });
  }
}

export function useLibrary() {
  const { exercises, removedExercises } = useRecords("doc");
  const library = useMemo(() => buildLibrary(exercises, removedExercises), [exercises, removedExercises]);
  return { ...library, addExercise, setRemoved };
}
