import { breakWrites, dayKey, expect, openWith, record, set, tab, test, workout } from "./app";

const OLD = dayKey(-1);
const LEGACY = {
  "ironlog.days": {
    [OLD]: {
      entries: [{ id: "old", groupId: "g", exerciseName: "Squat", stance: null, weight: 140, reps: 5, unit: "kg", intensityType: "-", timed: false }],
    },
  },
  "ironlog.maxes": { squat: 440, bench: null, deadlift: null, unit: "lb" },
  "macroJournal.v1": {
    foods: [],
    days: { [OLD]: [{ id: "f", foodId: "df-potatoes", name: "Potatoes", type: "solid", kcal: 77, protein: 2, fat: 0.1, carbs: 17, fiber: 2, qty: 200 }] },
    goal: { kcal: 2500 },
    removedFoods: [],
    extra: { byDay: {} },
  },
};

test("an import put off survives edits and a reload, then brings everything in", async ({ page }) => {
  await openWith(page, LEGACY);
  await page.getByRole("button", { name: "Not now" }).click();

  // Write on the same date, in all three kinds of data.
  await page.getByRole("button", { name: "Previous day" }).click();
  await page.getByRole("switch", { name: /notes/i }).click();
  await page.getByLabel("Session notes").fill("new note");
  await tab(page, "Food");
  await page.getByRole("button", { name: "Previous day" }).click();
  await page.getByRole("button", { name: "+250" }).click();
  await tab(page, "Goals");
  await page.getByLabel("Calories target").fill("2100");
  await page.getByRole("button", { name: /1RM|max/i }).first().click();
  await page.getByRole("dialog").getByRole("textbox").nth(1).fill("100");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await record(page, "doc/maxes"))?.bench).toBe(100);

  await page.reload();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText(/Imported 1 day and 1 set, plus 1 food entry/)).toBeVisible();

  const day = await record(page, `workout/${OLD}`);
  expect([day.notes, day.sets.map((s: { id: string }) => s.id)]).toEqual(["new note", ["old"]]);
  const food = await record(page, `food/${OLD}`);
  expect([food.water, food.entries.length]).toEqual([250, 1]);
  expect((await record(page, "doc/goals")).kcal).toBe(2100);
  // 440 lb arrives as kilograms beside the max typed since.
  expect(await record(page, "doc/maxes")).toMatchObject({ squat: 199.58, bench: 100 });
  // The originals are as they were.
  expect(await page.evaluate(() => localStorage.getItem("ironlog.days"))).toBe(JSON.stringify(LEGACY["ironlog.days"]));

  await page.reload();
  await expect(page.getByRole("button", { name: "Not now" })).toHaveCount(0);
});

test("history stays on screen when nothing can be saved, and the edit is not lost", async ({ page }) => {
  await openWith(page, { "ironlog.days": { [dayKey()]: workout(set({ id: "a", weight: 142.5 })) } });
  await expect(page.getByText("142.5").first()).toBeVisible();

  await breakWrites(page, true);
  await page.getByRole("switch", { name: /notes/i }).click();
  await page.getByLabel("Session notes").fill("typed while full");
  await expect(page.getByRole("alert")).toContainText("Not saved yet");
  await expect(page.getByText("142.5").first()).toBeVisible();

  await breakWrites(page, false);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect.poll(async () => (await record(page, `workout/${dayKey()}`)).notes).toBe("typed while full");
});

test("a backup downloads, and restores after everything is cleared", async ({ page }) => {
  await openWith(page, { "ironlog.days": { [dayKey()]: workout(set({ id: "a", weight: 142.5 })) } });
  await page.getByRole("button", { name: "Backup and restore" }).click();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download a backup" }).click(),
  ]);
  const path = await file.path();

  await page.evaluate(() => {
    localStorage.clear();
    return new Promise((done) => {
      const open = indexedDB.open("ironlog");
      open.onsuccess = () => {
        const tx = open.result.transaction("records", "readwrite");
        tx.objectStore("records").clear();
        tx.oncomplete = done;
      };
    });
  });
  await page.reload();
  await expect(page.getByText("142.5")).toHaveCount(0);

  await page.getByRole("button", { name: "Backup and restore" }).click();
  await page.locator('input[type="file"]').setInputFiles(path);
  await page.getByRole("button", { name: "Add what is missing here" }).click();
  await expect(page.getByText("Restored everything that was missing.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("142.5").first()).toBeVisible();
});

test("two tabs editing at once keep both edits", async ({ page, context }) => {
  await openWith(page);
  const other = await context.newPage();
  await other.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await other.goto("/");
  await tab(page, "Food");
  await tab(other, "Food");

  // Fired together, before either tab can hear about the other's.
  await Promise.all([
    page.getByRole("button", { name: "+250" }).click(),
    other.getByRole("button", { name: "One more can" }).click(),
  ]);
  await expect.poll(() => record(page, `food/${dayKey()}`)).toMatchObject({ water: 250, cans: 1 });
  await expect(page.locator(".mc-tval").nth(1)).toContainText("1");
  await expect(other.locator(".mc-tval").nth(0)).toContainText("250");
});

test("an edit made in the last moment before closing is there next time", async ({ page }) => {
  await openWith(page);
  await tab(page, "Food");
  await page.evaluate(() => {
    ([...document.querySelectorAll("button")].find((b) => b.textContent === "+250") as HTMLElement).click();
    location.reload();
  });
  await page.waitForLoadState();
  await tab(page, "Food");
  await expect(page.locator(".mc-tval").first()).toContainText("250");
  await expect.poll(async () => (await record(page, `food/${dayKey()}`))?.water).toBe(250);
});
