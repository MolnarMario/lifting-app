import { dayKey, expect, openWith, set, tab, test, workout } from "./app";

test("a dialog holds focus and gives it back", async ({ page }) => {
  await openWith(page);
  const opener = page.getByRole("button", { name: "Backup and restore" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Backup and restore" });
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press("Tab");
    // Focus may pass through the browser's own controls, never the page behind.
    expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest("dialog"))).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("tabs move with the arrow keys and name their panels", async ({ page }) => {
  await openWith(page);
  await page.getByRole("tab", { name: "Workout", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  const plates = page.getByRole("tab", { name: "Plates", exact: true });
  await expect(plates).toBeFocused();
  await expect(plates).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel", { name: "Plates" })).toBeVisible();
});

test("a food-only day opens from the combined calendar", async ({ page }) => {
  await openWith(page, { "ironlog.food.v1": { foods: [], days: { [dayKey()]: { entries: [], water: 1500, bw: null, cans: 1 } }, goal: {}, removedFoods: [] } });
  await tab(page, "Calendar");
  await page.getByRole("button", { name: /\+ Food/ }).click();
  await page.getByRole("button", { name: /10 kcal, 1.5 litres of water/ }).click();
  await expect(page.getByRole("dialog")).toContainText("10 kcal, 1.5 litres of water");
});

test("three years of food stays a page of a sensible size", async ({ page }) => {
  const days = Object.fromEntries(
    Array.from({ length: 1095 }, (_, i) => [
      dayKey(-i),
      { entries: [{ id: `e${i}`, foodId: "f", name: "Rice", type: "solid", qty: 500, unit: "g", kcal: 360, fat: 1, carbs: 79, fiber: 1, protein: 7 }], water: 0, bw: 80 + (i % 7) / 10, cans: 0 },
    ]),
  );
  await openWith(page, { "ironlog.food.v1": { foods: [], days, goal: {}, removedFoods: [] }, "ironlog.trends.range": "all" });
  await tab(page, "Food");
  await tab(page, "Trends");
  await expect(page.getByText(/of 1095 days logged/)).toBeVisible();
  const count = () => page.evaluate(() => document.querySelectorAll("*").length);
  const open = await count();
  console.log(`elements with All selected: ${open}`);
  expect(open).toBeLessThan(6000);

  // The same data, by keyboard, a page at a time.
  await page.getByText("Show the numbers").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("Page 1 of 37")).toBeVisible();
  await page.getByRole("button", { name: "Older" }).click();
  await page.getByRole("button", { name: /^Open / }).first().click();
  await expect(page.getByRole("tab", { name: "Today", exact: true }).last()).toHaveAttribute("aria-selected", "true");

  await tab(page, "Trends");
  await tab(page, "Workout");
  expect(await count()).toBeLessThan(open / 2);
});

test("a year typed wrong does not take the charts back to it", async ({ page }) => {
  await openWith(page, {
    "ironlog.days": { "0206-10-01": workout(set({ id: "a" })), [dayKey(-3)]: workout(set({ id: "b" })), [dayKey()]: workout(set({ id: "c" })) },
    "ironlog.progress.range": "all",
  });
  await tab(page, "Progress");
  await expect(page.getByText(/^4 days/)).toBeVisible();
});

test("a grouped bodyweight reading is converted to pounds once", async ({ page }) => {
  const dates = Array.from({ length: 730 }, (_, i) => dayKey(-i));
  await openWith(page, {
    "ironlog.food.v1": { foods: [], days: Object.fromEntries(dates.map((d) => [d, { entries: [], water: 0, bw: 80, cans: 0 }])), goal: {}, removedFoods: [] },
    "ironlog.days": Object.fromEntries(dates.filter((_, i) => i % 7 === 0).map((d) => [d, workout(set({ id: d }))])),
    "ironlog.progress.range": "all",
    "ironlog.unit": "lb",
  });
  await tab(page, "Progress");
  const chart = page.locator(".chart-wrap", { has: page.locator(".chart-hit") }).filter({ has: page.locator("text=/^17\\d/") }).last();
  await chart.scrollIntoViewIfNeeded();
  await chart.locator(".chart-hit").hover();
  // 80 kg. Converted twice it would read 389.
  await expect(chart).toContainText(/Bodyweight, average176\D/);
});

test("weekly tables start with the latest week", async ({ page }) => {
  const days = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [dayKey(-7 * i), workout(set({ id: `s${i}`, weight: i === 0 ? 77 : 100, reps: 1 }))]));
  await openWith(page, { "ironlog.days": days, "ironlog.progress.range": "all" });
  await tab(page, "Progress");
  const card = page.locator(".card", { has: page.getByText("Show the numbers") }).filter({ has: page.locator("caption, summary") }).filter({ hasText: /volume/i }).first();
  await card.getByText("Show the numbers").click();
  await expect(card.locator("tbody tr").first().locator("td").last()).toHaveText("77");
});

test("clicking a grouped best opens the session that set it", async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 900 });
  // Every session is a rest between records except one, well before the latest.
  const days = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [dayKey(-i), workout(set({ id: `s${i}`, weight: i === 350 ? 200 : 100, reps: 1 }))]));
  await openWith(page, { "ironlog.days": days, "ironlog.progress.range": "all" });
  await tab(page, "Progress");
  const chart = page.locator(".chart-wrap", { has: page.locator(".chart-pr") }).first();
  const top = await chart.locator(".chart-pr").evaluateAll((dots) =>
    dots.map((d) => ({ x: Number(d.getAttribute("cx")), y: Number(d.getAttribute("cy")) })).sort((a, b) => a.y - b.y)[0],
  );
  await chart.locator(".chart-hit").click({ position: top });
  await expect(page.getByRole("dialog").or(page.locator("table.log").first()).first()).toContainText("200");
});

test("clicking a grouped weight opens a day with a weigh-in", async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 900 });
  // One weigh-in every twenty days. The trend has a value on all of them.
  const days = Object.fromEntries(Array.from({ length: 700 }, (_, i) => [dayKey(-i), { entries: [], water: 250, bw: i % 20 === 10 ? 80 : null, cans: 0 }]));
  await openWith(page, { "ironlog.food.v1": { foods: [], days, goal: {}, removedFoods: [] }, "ironlog.trends.range": "all" });
  await tab(page, "Food");
  await tab(page, "Trends");
  const chart = page.locator(".card", { hasText: "Trending" }).locator(".chart-wrap").first();
  const dots = await chart.locator(".chart-dot").evaluateAll((all) => all.map((d) => ({ x: Number(d.getAttribute("cx")), y: Number(d.getAttribute("cy")) })));
  await chart.locator(".chart-hit").click({ position: dots[Math.floor(dots.length / 2)] });
  await expect(page.getByLabel(/bodyweight/i).first()).toHaveValue("80");
});
