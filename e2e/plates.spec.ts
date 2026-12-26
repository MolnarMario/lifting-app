import { dayKey, expect, openWith, set, tab, test, workout } from "./app";

const LB = { "ironlog.unit": "lb" };

test("decimal pounds stay the weight that was typed", async ({ page }) => {
  await openWith(page, LB);
  await tab(page, "Plates");
  const box = page.getByLabel("Target weight");
  await box.fill("135.0");
  await expect(page.locator(".pl-value")).toHaveText("135");
  await box.fill("132,5");
  await expect(box).toHaveValue("132.5");
  await expect(page.getByRole("status").filter({ hasText: "Asked for 132.5 lb, rounded to 135 lb" })).toBeVisible();
});

test("text that is not a weight is refused whole", async ({ page }) => {
  await openWith(page, LB);
  await tab(page, "Plates");
  const box = page.getByLabel("Target weight");
  await box.fill("225");
  await box.fill("1,135");
  await expect(box).toHaveValue("225");
  await expect(page.getByText("“1,135” is not a weight")).toBeVisible();
  await expect(page.locator(".pl-value")).toHaveText("225");
});

test("a target lighter than bar and collars says so until the collars come off", async ({ page }) => {
  await openWith(page);
  await tab(page, "Plates");
  await page.getByLabel("Target weight").fill("20");
  await expect(page.getByText("20 kg is below the minimum: the bar and collars weigh 25 kg")).toBeVisible();
  await expect(page.getByText("Use micro plates?")).toHaveCount(0);
  await page.getByRole("button", { name: /^Collars/ }).click();
  await expect(page.locator(".pl-value")).toHaveText("20");
  await expect(page.getByText(/below the minimum/)).toHaveCount(0);
});

test("a logged set beyond what the loader reaches keeps its own number", async ({ page }) => {
  await openWith(page, { "ironlog.days": { [dayKey()]: workout(set({ id: "a", weight: 600 })) } });
  await page.getByRole("button", { name: /Show plate loading/ }).click();
  await expect(page.getByText(/Asked for 600 kg, loaded 515 kg/)).toBeVisible();
});
