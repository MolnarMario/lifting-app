import { readFileSync } from "node:fs";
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

test("edits a tab could not save wait for it, then go to one still open", async ({ page, context }) => {
  await openWith(page);
  await tab(page, "Food");
  await breakWrites(page, true);
  await page.getByRole("button", { name: "+250" }).click();
  await expect(page.getByRole("alert")).toContainText("Not saved yet");

  const other = await context.newPage();
  await other.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await other.goto("/");
  await tab(other, "Food");
  await other.getByRole("button", { name: "+500" }).click();
  await expect.poll(async () => (await record(other, `food/${dayKey()}`))?.water).toBe(500);

  // Closing skips the "unsaved changes" prompt here, as a crash or a phone would.
  await page.close();
  await expect.poll(async () => (await record(other, `food/${dayKey()}`))?.water).toBe(750);
  await expect(other.locator(".mc-tval").first()).toContainText("750");
  expect(await other.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("ironlog-unsaved")))).toEqual([]);
});

test("a database that will not open at first is tried again, and loses nothing", async ({ page }) => {
  await openWith(page);
  await tab(page, "Food");
  await page.getByRole("button", { name: "+500" }).click();
  await expect.poll(async () => (await record(page, `food/${dayKey()}`))?.water).toBe(500);

  await page.addInitScript(() => {
    const proto = IDBFactory.prototype as any;
    proto.realOpen ??= proto.open;
    proto.open = () => {
      throw new DOMException("Not now", "UnknownError");
    };
  });
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("would not open your saved log");
  await tab(page, "Food");
  await page.getByRole("button", { name: "+250" }).click();
  await expect(page.locator(".mc-tval").first()).toContainText("250");

  await page.evaluate(() => {
    const proto = IDBFactory.prototype as any;
    proto.open = proto.realOpen;
  });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.locator(".mc-tval").first()).toContainText("750");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect.poll(async () => (await record(page, `food/${dayKey()}`))?.water).toBe(750);
});

test("the crash screen saves the raw data, and clears nothing it cannot clear fully", async ({ page }) => {
  await openWith(page, { "ironlog.days": { [dayKey()]: workout(set({ id: "a" })) } });
  // A day that can only be read in part.
  await page.evaluate(
    (id) =>
      new Promise((done) => {
        const open = indexedDB.open("ironlog");
        open.onsuccess = () => {
          const tx = open.result.transaction("records", "readwrite");
          tx.objectStore("records").put({ id, rev: "r1", value: { sets: [{ weight: 77 }] } });
          tx.oncomplete = done;
        };
      }),
    `workout/${dayKey(-2)}`,
  );
  await page.reload();
  await expect(page.getByText("Some saved data could not be read")).toBeVisible();

  await page.evaluate(() => {
    Number.prototype.toFixed = () => {
      throw new Error("made to break");
    };
  });
  await tab(page, "Progress");
  await expect(page.getByText("Something broke")).toBeVisible();
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Download my data" }).click(),
  ]);
  const saved = JSON.parse(readFileSync(await file.path(), "utf8"));
  expect(saved.unreadable).toEqual([{ id: `quarantine/workout/${dayKey(-2)}/r1`, value: { sets: [{ weight: 77 }] } }]);

  await page.getByText("The same error keeps coming back").click();
  await page.evaluate(() => {
    const proto = IDBObjectStore.prototype as any;
    proto.realDelete = proto.delete;
    proto.delete = () => {
      throw new DOMException("No", "UnknownError");
    };
  });
  const clear = async () => {
    await page.getByRole("button", { name: "Clear everything" }).click();
    await page.getByRole("button", { name: "Delete everything for good?" }).click();
  };
  await clear();
  await expect(page.getByRole("alert")).toContainText("Nothing was cleared");
  expect(await page.evaluate(() => localStorage.getItem("ironlog.days"))).not.toBeNull();
  expect(await record(page, `workout/${dayKey()}`)).not.toBeNull();

  await page.evaluate(() => {
    const proto = IDBObjectStore.prototype as any;
    proto.delete = proto.realDelete;
  });
  await clear();
  await expect(page.getByRole("tab", { name: "Workout", exact: true })).toBeVisible();
  expect(await record(page, `workout/${dayKey()}`)).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("ironlog.days"))).toBeNull();
});

test("a tab that fails after another was opened still hands its edits over", async ({ page, context }) => {
  await openWith(page);
  const other = await context.newPage();
  await other.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await other.goto("/");
  await tab(other, "Food");
  await tab(page, "Food");
  await breakWrites(page, true);
  await page.getByRole("button", { name: "+250" }).click();
  await expect(page.getByRole("alert")).toContainText("Not saved yet");
  await expect(other.locator(".mc-tval").first()).not.toContainText("250");
  await page.close();
  await expect(other.locator(".mc-tval").first()).toContainText("250");
  await expect.poll(async () => (await record(other, `food/${dayKey()}`))?.water).toBe(250);
});

test("a backup holds what another tab saved, heard of or not", async ({ page, context }) => {
  await page.addInitScript(() => {
    delete (window as any).BroadcastChannel;
  });
  await openWith(page);
  const other = await context.newPage();
  await other.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await other.goto("/");
  await tab(other, "Food");
  await other.getByRole("button", { name: "+250" }).click();
  await expect.poll(async () => (await record(other, `food/${dayKey()}`))?.water).toBe(250);

  await page.getByRole("button", { name: "Backup and restore" }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download a backup" }).click()]);
  const saved = JSON.parse(readFileSync(await file.path(), "utf8"));
  expect(saved.records.find((r: { id: string }) => r.id === `food/${dayKey()}`)?.value.water).toBe(250);
});

test("a restored backup offers the old data it carried, without a reload", async ({ page, browser }) => {
  await openWith(page, LEGACY);
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Download it" }).click()]);
  const path = await file.path();

  const context = await browser.newContext();
  const fresh = await context.newPage();
  await fresh.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await fresh.goto("/");
  await expect(fresh.getByRole("tab", { name: "Workout", exact: true })).toBeVisible();
  await expect(fresh.getByRole("button", { name: "Not now" })).toHaveCount(0);
  await fresh.getByRole("button", { name: "Backup and restore" }).click();
  await fresh.locator('input[type="file"]').setInputFiles(path);
  await fresh.getByRole("button", { name: "Add what is missing here" }).click();
  await expect(fresh.getByText("Restored everything that was missing.")).toBeVisible();
  await fresh.keyboard.press("Escape");
  await fresh.getByRole("button", { name: "Import", exact: true }).click();
  await expect(fresh.getByText(/Imported 1 day and 1 set/)).toBeVisible();

  // A device with old data of its own has no place for it, and says so.
  const busy = await context.newPage();
  await busy.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
  await busy.goto("/");
  await busy.evaluate(async () => {
    localStorage.clear();
    localStorage.setItem("ironlog.maxes", JSON.stringify({ squat: 100, bench: null, deadlift: null }));
  });
  await busy.reload();
  await busy.getByRole("button", { name: "Backup and restore" }).click();
  await busy.locator('input[type="file"]').setInputFiles(path);
  await busy.getByRole("button", { name: "Add what is missing here" }).click();
  await expect(busy.getByText(/still only in the file/)).toBeVisible();
  await context.close();
});

test("picking another backup file puts the first one away", async ({ page }) => {
  await openWith(page);
  await page.getByRole("button", { name: "Backup and restore" }).click();
  const backup = (name: string, text: string) => ({ name, mimeType: "application/json", buffer: Buffer.from(text) });
  const input = page.locator('input[type="file"]');
  await input.setInputFiles(backup("good.json", JSON.stringify({ app: "ironlog", format: 1, savedAt: "", records: [] })));
  const replace = page.getByRole("button", { name: "Replace everything here" });
  await expect(replace).toBeVisible();

  await page.evaluate(() => {
    File.prototype.text = () => new Promise((_, reject) => setTimeout(() => reject(new Error("gone")), 1500));
  });
  await input.setInputFiles(backup("bad.json", "{}"));
  await expect(replace).toHaveCount(0, { timeout: 1000 });
  await expect(page.getByText("That file could not be read (gone).")).toBeVisible();
  await expect(replace).toHaveCount(0);
});
