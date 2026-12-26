import type { Page } from "@playwright/test";
import { dayKey, expect, openWith, record, tab, test } from "./app";

/**
 * The scanner, with the two outside services it uses played by the test: the
 * OCR engine (a worker script normally fetched from a CDN) and Open Food Facts.
 */

/** Answers tesseract.js's worker protocol, "reading" the given text from any photo. */
function fakeEngine(page: Page, text: string) {
  return page.route(/cdn\.jsdelivr\.net.*worker\.min\.js/, (route) =>
    route.fulfill({
      contentType: "application/javascript",
      headers: { "access-control-allow-origin": "*" },
      body: `onmessage = ({ data: { workerId, jobId, action } }) =>
        postMessage({ workerId, jobId, action, status: "resolve",
          data: action === "recognize" ? { text: ${JSON.stringify(text)}, confidence: 90, blocks: [] } : {} });`,
    }),
  );
}

/** A photo as a PNG: an EAN-13 barcode, or a blank page. */
async function photo(page: Page, code?: string) {
  const url = await page.evaluate((digits) => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 300;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 600, 300);
    if (digits) {
      const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
      const parity = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"][Number(digits[0])];
      const flip = (bits: string) => bits.replace(/./g, (b) => (b === "1" ? "0" : "1"));
      let bits = "101";
      for (let i = 1; i <= 6; i++) {
        const left = L[Number(digits[i])];
        bits += parity[i - 1] === "L" ? left : [...flip(left)].reverse().join("");
      }
      bits += "01010";
      for (let i = 7; i <= 12; i++) bits += flip(L[Number(digits[i])]);
      bits += "101";
      ctx.fillStyle = "#000";
      [...bits].forEach((b, i) => b === "1" && ctx.fillRect(110 + i * 4, 40, 4, 200));
    }
    return canvas.toDataURL("image/png");
  }, code);
  return { name: "label.png", mimeType: "image/png", buffer: Buffer.from(url.split(",")[1], "base64") };
}

const CODE = "4006381333931";

async function openScanner(page: Page) {
  await openWith(page);
  await tab(page, "Food");
  await page.getByRole("button", { name: "Scan a food label" }).click();
}

test("numbers per serving cannot be saved until the serving is known", async ({ page }) => {
  await fakeEngine(page, "Nutrition Facts\nAmount per serving\nCalories 120\nProtein 3g");
  await openScanner(page);
  await page.locator('input[type="file"]').setInputFiles(await photo(page));
  await page.getByRole("button", { name: "Find the table and scan" }).click();

  await expect(page.getByLabel("Calories per serving")).toHaveValue("120");
  await page.getByPlaceholder("What is it?").fill("Crackers");
  await page.getByLabel("How much you had").fill("30");
  await page.getByRole("button", { name: "Add to pantry" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("per serving");
  expect(await record(page, "doc/foods")).toBeNull();

  await page.getByLabel("Serving size in g").fill("30");
  await page.getByRole("button", { name: "Convert to per 100" }).click();
  await expect(page.getByLabel("Calories per 100")).toHaveValue("400");
  await page.getByRole("button", { name: "Add to pantry" }).click();

  // The food and the portion are one save, and the portion is the 120 kcal on the pack.
  await expect(page.locator(".mc-kcal")).toHaveText("120");
  await expect.poll(async () => (await record(page, `food/${dayKey()}`))?.entries.length).toBe(1);
  expect((await record(page, "doc/foods"))[0]).toMatchObject({ name: "Crackers", kcal: 400, protein: 10 });
});

test("a second photo starts from nothing, not from the first product", async ({ page }) => {
  await fakeEngine(page, "Typical values per 100 g\nEnergy\n840 kJ / 200 kcal\nProtein 7 g");
  let asked = 0;
  await page.route(/openfoodfacts\.org/, (route) => {
    asked++;
    return route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      json: { status: 1, code: CODE, product: { product_name: "Orange Juice", quantity: "1 L", categories_tags: ["en:beverages"], nutriments: { "energy-kcal_100g": 45, proteins_100g: 0.7, carbohydrates_100g: 10, fat_100g: 0.2 } } },
    });
  });
  await openScanner(page);
  await page.locator('input[type="file"]').setInputFiles(await photo(page, CODE));
  await expect(page.getByPlaceholder("What is it?")).toHaveValue("Orange Juice");
  expect(asked).toBe(1);
  await page.getByLabel("How much you had").fill("250");

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Retake" }).click();
  await page.locator('input[type="file"]').setInputFiles(await photo(page));
  await page.getByRole("button", { name: "Find the table and scan" }).click();
  await expect(page.getByLabel("Calories per 100")).toHaveValue("200");
  await expect(page.getByPlaceholder("What is it?")).toHaveValue("");
  await expect(page.getByLabel("How much you had")).toHaveValue("");
  await expect(page.getByLabel("Carbs per 100")).toHaveValue("");
});

test("with lookups off, a barcode is not sent anywhere", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (request) => /openfoodfacts/.test(request.url()) && outside.push(request.url()));
  await openScanner(page);
  await expect(page.getByText(/openfoodfacts\.org, which receives its number/)).toBeVisible();
  await page.getByRole("switch", { name: "Look up barcodes online" }).click();
  await page.locator('input[type="file"]').setInputFiles(await photo(page, CODE));
  await expect(page.getByRole("button", { name: "Find the table and scan" })).toBeVisible();
  expect(outside).toEqual([]);
});

test("a finished crop box stays put, and a cancelled one is undone", async ({ page }) => {
  await openScanner(page);
  await page.locator('input[type="file"]').setInputFiles(await photo(page));
  const frame = page.locator(".scan-frame");
  await expect(frame).toBeVisible();
  const box = (await frame.boundingBox())!;
  const at = (x: number, y: number) => [box.x + x, box.y + y] as const;

  await page.mouse.move(...at(20, 20));
  await page.mouse.down();
  await page.mouse.move(...at(120, 80));
  await page.mouse.up();
  const drawn = await page.locator(".scan-sel").getAttribute("style");
  await page.mouse.move(...at(200, 120));
  expect(await page.locator(".scan-sel").getAttribute("style")).toBe(drawn);

  await page.mouse.move(...at(150, 20));
  await page.mouse.down();
  await page.mouse.move(...at(250, 90));
  await frame.dispatchEvent("pointercancel", { pointerId: 1, bubbles: true });
  expect(await page.locator(".scan-sel").getAttribute("style")).toBe(drawn);
  await page.mouse.up();
});

test("without the scanner, the numbers can be typed in", async ({ page }) => {
  await openScanner(page);
  await page.locator('input[type="file"]').setInputFiles(await photo(page));
  await page.getByRole("button", { name: "Find the table and scan" }).click();
  await page.getByRole("button", { name: "Enter them yourself" }).click();
  await expect(page.getByLabel("Calories per 100")).toHaveValue("");
});
