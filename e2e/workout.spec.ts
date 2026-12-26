import { dayKey, expect, openWith, record, set, tab, test, workout } from "./app";

const TODAY = dayKey();

test("a deleted timed exercise keeps its name, its seconds and the day's totals", async ({ page }) => {
  await openWith(page, {
    "ironlog.days": {
      [TODAY]: workout(set({ id: "a", weight: 160, reps: 3 }), set({ id: "b", exerciseId: "cx-weighted-hold", weight: 20, reps: 60 })),
    },
    "ironlog.custom": [{ id: "cx-weighted-hold", name: "Weighted Hold", group: "Other", hasStance: false, belt: false, straps: false, kneeGear: false, timed: true, isCustom: true }],
  });
  const log = page.locator("table.log").first();
  await expect(log).toContainText("60s");
  const before = await page.locator(".card", { has: log }).innerText();
  expect(before).toContain("480");

  await tab(page, "Exercises");
  await page.getByRole("button", { name: "Remove Weighted Hold" }).click();
  await tab(page, "Today");
  expect(await page.locator(".card", { has: log }).innerText()).toBe(before);

  await page.reload();
  expect(await page.locator(".card", { has: log }).innerText()).toBe(before);

  await tab(page, "Exercises");
  await page.getByRole("button", { name: "Restore Weighted Hold" }).click();
  await expect(page.getByRole("button", { name: "Remove Weighted Hold" })).toBeVisible();
});

const EDITED = {
  "ironlog.days": {
    [TODAY]: workout(set({ id: "a", weight: 120, reps: 5, intensityType: "pct", intensityValue: 80, kneeGear: "Wraps", stance: "sumo" })),
  },
  "ironlog.maxes": { squat: 150, bench: null, deadlift: null },
};

test("a max changed in another tab leaves the set being edited alone", async ({ page, context }) => {
  await openWith(page, EDITED);
  await page.getByRole("button", { name: /^Edit set/ }).click();
  const editor = page.getByRole("dialog").or(page.locator(".card", { hasText: "Edit set" })).last();
  await expect(editor.getByLabel(/^Weight/)).toHaveValue("120");

  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: /1RM|max/i }).first().click();
  await other.getByRole("dialog").getByRole("textbox").first().fill("200");
  await expect(page.getByText(/160 kg/)).toBeVisible();
  await expect(editor.getByLabel(/^Weight/)).toHaveValue("120");

  await page.getByRole("button", { name: "Use that weight" }).click();
  await expect(editor.getByLabel(/^Weight/)).toHaveValue("160");
});

test("changing a set's exercise drops the gear that no longer applies", async ({ page }) => {
  await openWith(page, EDITED);
  await page.getByRole("button", { name: /^Edit set/ }).click();
  await page.getByRole("button", { name: /Squat/ }).last().click();
  await page.getByLabel("Search exercises").fill("Pull-Up");
  await page.getByRole("dialog").getByText("Pull-Up", { exact: true }).click();
  await page.getByRole("button", { name: /^Save/ }).click();

  await expect.poll(async () => (await record(page, `workout/${TODAY}`)).sets[0].exerciseId).toBe("def-pull-up");
  const saved = (await record(page, `workout/${TODAY}`)).sets[0];
  expect([saved.id, saved.groupId, saved.weight]).toEqual(["a", "g", 120]);
  expect(saved.kneeGear).toBeUndefined();
  expect(saved.stance).toBeUndefined();
});

test("a removed set can be put back where it was", async ({ page }) => {
  await openWith(page, {
    "ironlog.days": { [TODAY]: workout(set({ id: "a", weight: 100 }), set({ id: "b", weight: 110 }), set({ id: "c", weight: 120 })) },
  });
  await page.getByRole("button", { name: /^Delete set 2/ }).click();
  await expect.poll(async () => (await record(page, `workout/${TODAY}`)).sets.length).toBe(2);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await record(page, `workout/${TODAY}`)).sets.map((s: { id: string }) => s.id)).toEqual(["a", "b", "c"]);
});

test("the day moves on at midnight, unless another day was picked", async ({ page }) => {
  await page.clock.install({ time: new Date(2026, 9, 1, 23, 59, 30) });
  await openWith(page);
  await expect(page.locator(".date-label, .datebar").first()).toContainText("October 1");
  await page.clock.runFor(60_000);
  await expect(page.locator(".date-label, .datebar").first()).toContainText("October 2");

  await page.getByRole("button", { name: "Previous day" }).click();
  await page.clock.runFor(24 * 60 * 60 * 1000);
  await expect(page.locator(".date-label, .datebar").first()).toContainText("October 1");
});

test("editing a set keeps recorded gear the form does not offer", async ({ page }) => {
  await openWith(page, { "ironlog.days": { [TODAY]: workout(set({ id: "a", weight: 120, straps: true, stance: "sumo", kneeGear: "Wraps" })) } });
  await page.getByRole("button", { name: /^Edit set/ }).click();
  const editor = page.getByRole("dialog").or(page.locator(".card", { hasText: "Edit set" })).last();
  await editor.getByLabel(/^Weight/).fill("125");
  await page.getByRole("button", { name: /^Save/ }).click();
  await expect.poll(async () => (await record(page, `workout/${TODAY}`)).sets[0]).toMatchObject({ weight: 125, straps: true, stance: "sumo", kneeGear: "Wraps" });
});

test("switching exercise and back never turns reps into seconds", async ({ page }) => {
  // Held for time, though its exercise counts reps.
  await openWith(page, { "ironlog.days": { [TODAY]: workout(set({ id: "a", weight: 20, reps: 60, measure: "seconds" })) } });
  await page.getByRole("button", { name: /^Edit set/ }).click();
  const count = page.getByLabel(/^(Reps|Seconds held)$/).last();
  await expect(count).toHaveValue("60");
  const choose = async (from: RegExp, name: string) => {
    await page.getByRole("button", { name: from }).last().click();
    await page.getByLabel("Search exercises").fill(name);
    await page.getByRole("dialog").getByText(name, { exact: true }).click();
  };
  await choose(/Squat/, "Pull-Up");
  await expect(count).toHaveValue("");
  await count.fill("8");
  await choose(/Pull-Up/, "Squat");
  await expect(count).toHaveValue("");
});
