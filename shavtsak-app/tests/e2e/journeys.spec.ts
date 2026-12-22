/* eslint-disable @typescript-eslint/no-explicit-any */
// Core journeys, in a phone-sized browser against the real backend. Each test starts from the demo data.
import { apiAs, board, CC, enter, expect, hours, ilDate, PASSWORD, picker, slots, SOLDIER, test } from "./helpers";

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

test("commander staffs a duty in the picker; the soldier sees it on his phone", async ({ page, request, browser }) => {
  await enter(page, await apiAs(request, CC), "/schedule");
  await board.emptyDayFill(page);                       // empty day: "fill in time order" opens the first task
  const dlg = picker(page);
  await expect(dlg.getByRole("heading", { name: "תורן" })).toBeVisible();
  await dlg.getByRole("button", { name: /^דילוג/ }).click();   // skip the 24h duty, next is the morning patrol
  await expect(dlg.getByRole("heading", { name: "סיור בוקר" })).toBeVisible();
  await dlg.getByRole("checkbox", { name: /^נדב אורן/ }).click();
  await expect(dlg.getByRole("button", { name: /1 מתוך 3/ })).toBeVisible();
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await expect(page.getByText(/סיור בוקר: נשמר/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(board.row(page, "סיור בוקר")).toContainText("נדב אורן");
  await expect(board.row(page, "סיור בוקר")).toContainText("חסרים 2");
  await page.reload();
  await expect(board.row(page, "סיור בוקר")).toContainText("נדב אורן");

  const phone = await (await browser.newContext()).newPage();
  await enter(phone, await apiAs(request, SOLDIER), "/my-tasks");
  await expect(phone.getByRole("button", { name: /סיור בוקר/ })).toContainText("07:00–15:00");
});

test("commander creates a duty type and it appears on the board", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "1", soldierIds: ["5"], slots: slots(hours(7, 8), "5") });
  await enter(page, cc, "/tasks");
  await page.getByRole("button", { name: "+ הוסף משימה" }).click();
  await page.getByPlaceholder(/סיור בוקר, שמירה/).fill("תורנות מטבח");
  await page.getByRole("button", { name: "ערב 15:00-23:00" }).click();
  await page.getByRole("button", { name: "הוסף משימה", exact: true }).click();
  await expect(page.getByRole("heading", { name: "תורנות מטבח" })).toBeVisible();
  await page.goto("/schedule");
  await expect(board.row(page, "תורנות מטבח")).toContainText("עוד לא שובץ אף אחד");
});

test("new soldier: added by commander, signs up with the unit code, lands on his profile", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await enter(page, cc, "/soldiers");
  await page.getByRole("button", { name: "+ הוסף חייל" }).click();
  await page.getByPlaceholder("שם פרטי").fill("נועם");
  await page.getByPlaceholder("שם משפחה").fill("בדיקה");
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

test("forgotten password: commander issues a code, soldier uses it and is inside (QA-26)", async ({ page, request }) => {
  const code = (await (await apiAs(request, CC)).call("POST", "/auth/reset-code/create", { soldierId: "5" })).body.code;
  await page.goto("/login");
  await page.getByRole("button", { name: "שכחתי סיסמא" }).click();
  await page.getByPlaceholder("1234567").fill(SOLDIER);
  await page.getByRole("button", { name: "יש לי קוד" }).click();
  await page.locator("form input").nth(0).fill(code);
  await page.locator("form input").nth(1).fill("secret12");
  await page.locator("form input").nth(2).fill("secret12");
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByText("שלום, נדב אורן")).toBeVisible();
});

test("a plain soldier: no management tiles; the board opens read-only details", async ({ page, request }) => {
  await (await apiAs(request, CC)).call("POST", "/assignments", { date: ilDate(), taskId: "1", soldierIds: ["6"], slots: slots(hours(7, 8), "6") });
  await enter(page, await apiAs(request, SOLDIER), "/");
  await expect(page.getByText("המשימות שלי")).toBeVisible();
  await expect(page.getByText("ניהול כוח אדם")).toHaveCount(0);
  await expect(page.getByText("ניהול משימות")).toHaveCount(0);
  await page.goto("/schedule");
  await board.row(page, "סיור בוקר").click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByText("תומר הדס")).toBeVisible();
  await expect(dlg.getByRole("checkbox")).toHaveCount(0);
  await expect(dlg.getByRole("button", { name: /^שמירה/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "שיתוף" })).toHaveCount(0);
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

test("server failure while saving: the reason is shown and the selection is kept", async ({ page, request }) => {
  await enter(page, await apiAs(request, CC), "/schedule");
  await board.emptyDayFill(page);
  const dlg = picker(page);
  await dlg.getByRole("checkbox", { name: /^נדב אורן/ }).click();
  await page.route("**/api/assignments**", r => r.request().method() === "GET" ? r.continue() : r.abort());
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await expect(dlg.getByRole("alert")).toBeVisible();
  await expect(dlg.getByRole("checkbox", { name: /^נדב אורן/ })).toHaveAttribute("aria-checked", "true");
});

test("night duty split between two soldiers is shown as two ranges across midnight", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  const hs = hours(23, 8);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "3", soldierIds: ["5", "6"],
    slots: [...slots(hs.slice(0, 4), "5"), ...slots(hs.slice(4), "6")] });
  await enter(page, await apiAs(request, "1000007"), "/schedule");   // a plain soldier: read-only details
  await board.row(page, "סיור לילה").click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByText("23:00 עד 03:00")).toBeVisible();
  await expect(dlg.getByText("03:00 עד 07:00")).toBeVisible();
});
