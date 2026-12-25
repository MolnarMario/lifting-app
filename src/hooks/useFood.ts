import { useCallback, useMemo } from "react";
import { useRecords } from "./useRecords";
import { appStore } from "../lib/appStore";
import { DEFAULT_FOODS } from "../data/foods";
import { putFoodBack, emptyFoodDay } from "../lib/food";
import type { Food, FoodDay, FoodGoals } from "../lib/food";

function updateDay(key: string, patch: (day: FoodDay) => FoodDay) {
  appStore().update(`food/${key}`, patch);
}

function setGoals(patch: Partial<FoodGoals>) {
  appStore().update<FoodGoals>("doc/goals", (goals) => ({ ...goals, ...patch }));
}

function addFood(food: Food) {
  appStore().update<Food[]>("doc/foods", (foods) => [...foods, food]);
}

/** Reverses the removal of a custom food. */
function returnFood(food: Food) {
  appStore().update<Food[]>("doc/foods", (foods) => putFoodBack(foods, food));
}

/** Custom foods are dropped outright; built-ins are only hidden. */
function removeFood(id: string) {
  const store = appStore();
  if (store.view("doc").foods.some((f) => f.id === id)) {
    store.update<Food[]>("doc/foods", (foods) => foods.filter((f) => f.id !== id));
  } else {
    store.update<string[]>("doc/removedFoods", (ids) => (ids.includes(id) ? ids : [...ids, id]));
  }
}

function restoreFood(id: string) {
  appStore().update<string[]>("doc/removedFoods", (ids) => ids.filter((other) => other !== id));
}

export function useFood() {
  const days = useRecords("food");
  const { foods, removedFoods, goals } = useRecords("doc");

  const pantry = useMemo<Food[]>(() => {
    const builtins = DEFAULT_FOODS.filter((f) => !removedFoods.includes(f.id));
    return [...builtins, ...foods].sort((a, b) => a.name.localeCompare(b.name));
  }, [foods, removedFoods]);
  const hidden = useMemo(() => DEFAULT_FOODS.filter((f) => removedFoods.includes(f.id)), [removedFoods]);

  const getDay = useCallback((key: string): FoodDay => days[key] ?? emptyFoodDay(), [days]);

  return { days, goals, pantry, hidden, getDay, updateDay, setGoals, addFood, removeFood, restoreFood, returnFood };
}
