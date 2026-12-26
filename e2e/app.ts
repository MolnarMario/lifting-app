import { test as base, expect } from "@playwright/test";
import type { Page } from "@playwright/test";

export { expect };

/** Every test runs with the outside world cut off; one that needs it says what it answers. */
export const test = base.extend({
  page: async ({ page }, use) => {
    await page.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
    await use(page);
  },
});

const pad = (n: number) => String(n).padStart(2, "0");

/** A date key `delta` days from today, in the browser's and Node's shared time zone. */
export function dayKey(delta = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + delta);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Puts data in localStorage before the app first loads. Reloads leave it alone. */
export async function openWith(page: Page, saved: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript((data) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(data)) localStorage.setItem(key, JSON.stringify(value));
  }, saved);
  await page.goto("/");
  await expect(page.getByRole("tab", { name: "Workout", exact: true })).toBeVisible();
}

interface SetFields {
  id: string;
  exerciseId?: string;
  weight?: number;
  reps?: number;
  [field: string]: unknown;
}

export const set = (fields: SetFields) => ({
  groupId: "g",
  exerciseId: "def-squat",
  weight: 100,
  reps: 5,
  intensityType: "none",
  intensityValue: null,
  ...fields,
});

export const workout = (...sets: ReturnType<typeof set>[]) => ({ sets });

export const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true }).click();

/** What the database holds for a record, or null. */
export function record(page: Page, id: string): Promise<any> {
  return page.evaluate(
    (key) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open("ironlog");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const get = open.result.transaction("records").objectStore("records").get(key);
          get.onsuccess = () => {
            open.result.close();
            resolve(get.result?.value ?? null);
          };
        };
      }),
    id,
  );
}

/** Makes every database write fail the way a full disk does, until told otherwise. */
export async function breakWrites(page: Page, broken: boolean): Promise<void> {
  await page.evaluate((on) => {
    const proto = IDBObjectStore.prototype as any;
    proto.realPut ??= proto.put;
    proto.put = on
      ? () => {
          throw new DOMException("No room", "QuotaExceededError");
        }
      : proto.realPut;
  }, broken);
}
