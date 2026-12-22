/* eslint-disable @typescript-eslint/no-explicit-any */
import { apiAs, CC, enter, expect, hours, ilDate, PASSWORD, SC1, slots, SOLDIER, test } from "./helpers";

test("login: wrong password is explained, right password enters, logout really logs out", async ({ page }) => {
  await page.goto("/login");
  await page.getByPlaceholder("1234567").fill(CC);
  await page.locator('input[type="password"]').fill("wrong-one");
  await page.getByRole("button", { name: "כניסה", exact: true }).click();
  await expect(page.getByText("פרטים שגויים")).toBeVisible();
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole("button", { name: "כניסה", exact: true }).click();
  await expect(page.getByText("שלום, איתן ברוש")).toBeVisible();
  await page.getByRole("button", { name: "יציאה מהמערכת" }).click();
  await expect(page).toHaveURL(/login/);
  await page.goto("/schedule");
  await expect(page).toHaveURL(/login/);
});

test("commander staffs a duty and the soldier sees it on his phone", async ({ page, request, browser }) => {
  await enter(page, await apiAs(request, CC), "/schedule");
  const card = page.locator("div.bg-white", { has: page.getByRole("heading", { name: "סיור בוקר" }) }).last();
  await card.getByRole("button", { name: "שבץ חיילים" }).click();
  await page.getByRole("checkbox", { name: /נדב אורן/ }).check();
  await page.getByRole("button", { name: "שמור שיבוץ" }).click();
  await expect(card.getByText("נדב אורן")).toBeVisible();
  await expect(card.getByText("1/3")).toBeVisible();
  await page.reload();
  await expect(card.getByText("נדב אורן")).toBeVisible();

  const phone = await (await browser.newContext()).newPage();
  await enter(phone, await apiAs(request, SOLDIER), "/my-tasks");
  await expect(phone.getByRole("button", { name: /סיור בוקר/ })).toContainText("07:00–15:00");
});

test("commander creates a duty type and it appears on the board", async ({ page, request }) => {
  await enter(page, await apiAs(request, CC), "/tasks");
  await page.getByRole("button", { name: "+ הוסף משימה" }).click();
  await page.getByPlaceholder(/סיור בוקר, שמירה/).fill("תורנות מטבח");
  await page.getByRole("button", { name: "ערב 15:00-23:00" }).click();
  await page.getByRole("button", { name: "הוסף משימה", exact: true }).click();
  await expect(page.getByRole("heading", { name: "תורנות מטבח" })).toBeVisible();
  await page.goto("/schedule");
  await expect(page.getByRole("heading", { name: "תורנות מטבח" })).toBeVisible();
});

test("new soldier: added by commander, signs up with the unit code, lands on his profile", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await enter(page, cc, "/soldiers");
  await page.getByRole("button", { name: "+ הוסף חייל" }).click();
  await page.getByPlaceholder("שם פרטי").fill("נועם");
  await page.getByPlaceholder("שם משפחה").fill("חדש");
  await page.getByPlaceholder("0000000", { exact: true }).fill("7654321");
  await page.getByRole("button", { name: "הוסף חייל", exact: true }).click();
  await expect.poll(async () => (await cc.call("GET", "/soldiers")).body.some((s: any) => s.personalNumber === "7654321")).toBe(true);
  await page.evaluate(() => localStorage.clear());

  await page.goto("/login");
  await page.getByRole("button", { name: "צור חשבון" }).click();
  await page.getByRole("button", { name: /הצטרף למסגרת קיימת/ }).click();
  await page.getByPlaceholder("1234567").fill("7654321");
  await page.getByPlaceholder("מקבלים מהמפקד").fill("SOLD2026");
  await page.locator('input[autocomplete="new-password"]').nth(0).fill("secret12");
  await page.locator('input[autocomplete="new-password"]').nth(1).fill("secret12");
  await page.getByRole("button", { name: "צור חשבון" }).click();
  await expect(page).toHaveURL(/profile\?welcome/);
  await expect(page.getByText("ברוך הבא")).toBeVisible();
});

test("forgotten password: commander issues a code, soldier uses it", async ({ page, request }) => {
  const code = (await (await apiAs(request, CC)).call("POST", "/auth/reset-code/create", { soldierId: "5" })).body.code;
  await page.goto("/login");
  await page.getByRole("button", { name: "שכחתי סיסמא" }).click();
  await page.getByPlaceholder("1234567").fill(SOLDIER);
  await page.getByRole("button", { name: "יש לי קוד" }).click();
  await page.locator("form input").nth(0).fill(code);
  await page.locator("form input").nth(1).fill("secret12");
  await page.locator("form input").nth(2).fill("secret12");
  await page.locator('form button[type="submit"]').click();
  // the app then asks for a password a second time: see QA-26 in known-bugs.spec.ts
  await expect.poll(async () => (await request.post("/api/auth/password/login", { data: { identifier: SOLDIER, password: "secret12" } })).status()).toBe(200);
});

test("a plain soldier gets no management tiles and no edit buttons", async ({ page, request }) => {
  await enter(page, await apiAs(request, SOLDIER), "/");
  await expect(page.getByText("המשימות שלי")).toBeVisible();
  await expect(page.getByText("ניהול כוח אדם")).toHaveCount(0);
  await expect(page.getByText("ניהול משימות")).toHaveCount(0);
  await page.goto("/schedule");
  await expect(page.getByRole("heading", { name: "סיור בוקר" })).toBeVisible();
  await expect(page.getByRole("button", { name: /שבץ|ערוך שיבוץ/ })).toHaveCount(0);
});

test("HTML in a name is shown as text, never executed", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  const s = (await cc.call("GET", "/soldiers")).body.find((x: any) => x.id === "5");
  await cc.call("PUT", "/soldiers/5", { ...s, firstName: "<img src=x onerror=window.pwned=1>" });
  await enter(page, cc, "/phonebook");
  await expect(page.getByText("<img src=x onerror=window.pwned=1>").first()).toBeVisible();
  expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
});

test("expired session goes back to login instead of a broken page", async ({ page, request }) => {
  const api = await apiAs(request, CC);
  await enter(page, { ...api, token: "expired.or.broken" }, "/schedule");
  await expect(page).toHaveURL(/login/);
});

test("server failure while saving: message shown and the commander's selection is kept", async ({ page, request }) => {
  await enter(page, await apiAs(request, CC), "/schedule");
  await page.getByRole("button", { name: "➕ שבץ חיילים", exact: true }).first().click();
  await page.getByRole("checkbox", { name: /נדב/ }).check();
  await page.route("**/api/assignments", r => r.abort());
  await page.getByRole("button", { name: "שמור שיבוץ" }).click();
  await expect(page.getByText("שגיאה בשמירת השיבוץ")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /נדב/ })).toBeChecked();
});

test("night duty is shown as one row 23:00–07:00 in the board's details", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  const hs = hours(23, 8);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "3", soldierIds: ["5", "6"], slots: [...slots(hs.slice(0, 4), "5"), ...slots(hs.slice(4), "6")] });
  await enter(page, await apiAs(request, SC1), "/schedule");
  await expect(page.getByText("23:00–03:00")).toBeVisible();
  await expect(page.getByText("03:00–07:00")).toBeVisible();
});
