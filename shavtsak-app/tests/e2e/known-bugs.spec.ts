/* eslint-disable @typescript-eslint/no-explicit-any */
// Each test states the CORRECT behaviour and is marked as expected to fail.
// When a bug is fixed Playwright reports "expected to fail, but passed": delete the marker.
// SHOW_BUGS=1 turns the markers off, to see the real failures and screenshots.
import { apiAs, CC, enter, expect, hours, ilDate, SC1, slots, SOLDIER, test } from "./helpers";

const bug = (id: string) => test.fail(!process.env.SHOW_BUGS, id);
const card = (page: any, name: string) => page.locator("div.bg-white", { has: page.getByRole("heading", { name }) }).last();

test("QA-09a soldier on the night shift sees 23:00–07:00", async ({ page, request }) => {
  bug("QA-09");
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "3", soldierIds: ["5"], slots: slots(hours(23, 8), "5") });
  await enter(page, await apiAs(request, SOLDIER), "/my-tasks");
  await expect(page.getByRole("button", { name: /סיור לילה/ })).toContainText("23:00–07:00");
});

test("QA-09b soldier with two separate hours is not told he is on duty in between", async ({ page, request }) => {
  bug("QA-09");
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "4", soldierIds: ["5"], slots: slots(["07:00", "17:00"], "5") });
  await enter(page, await apiAs(request, SOLDIER), "/my-tasks");
  const chip = page.getByRole("button", { name: /שמירה בשער/ });
  await expect(chip).toBeVisible();
  await expect(chip).not.toContainText("07:00–18:00");
});

test("QA-14 at 01:00 at night the board opens on today", async ({ page, request }) => {
  bug("QA-14");
  await page.clock.setFixedTime(new Date("2026-12-10T01:00:00+02:00"));
  await enter(page, await apiAs(request, CC), "/schedule");
  await expect(page.locator('input[type="date"]')).toHaveValue("2026-12-10");
});

test("QA-14b 'previous day' does not skip a day when the clock changes", async ({ page, request }) => {
  bug("QA-14");
  await enter(page, await apiAs(request, CC), "/schedule");
  await page.locator('input[type="date"]').fill("2026-10-25");
  await page.getByRole("button", { name: /יום קודם/ }).click();
  await expect(page.locator('input[type="date"]')).toHaveValue("2026-10-24");
});

test("QA-17 clearing the date and pressing 'next day' does not crash the page", async ({ page, request }) => {
  bug("QA-17");
  const errors: string[] = [];
  page.on("pageerror", e => errors.push(e.message));
  await enter(page, await apiAs(request, CC), "/schedule");
  await page.locator('input[type="date"]').fill("");
  await page.getByRole("button", { name: /יום הבא/ }).click();
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test("QA-18 failed loading is not shown as an empty unit", async ({ page, request }) => {
  bug("QA-18");
  await page.route("**/api/tasks", r => r.fulfill({ status: 500, body: "{}" }));
  await enter(page, await apiAs(request, CC), "/schedule");
  await expect(page.getByText("שגיאה בטעינת הנתונים")).toBeVisible();
  await expect(page.getByText("אין משימות מוגדרות")).toHaveCount(0);
});

test("QA-05 the delete dialog tells the truth about existing duties", async ({ page, request }) => {
  bug("QA-05");
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: "2026-01-01", taskId: "1", soldierIds: ["5"], slots: [] });
  await enter(page, cc, "/tasks");
  await page.getByRole("button", { name: "מחק" }).first().click();
  await expect(page.getByText("שיבוצים קיימים לא יושפעו")).toBeVisible();
  await page.locator("div.fixed").getByRole("button", { name: "מחק" }).click();
  await expect(page.getByRole("heading", { name: "סיור בוקר" })).toHaveCount(0);
  expect((await cc.call("GET", "/assignments")).body).toHaveLength(1);
});

test("QA-12 a soldier who became inactive does not silently fill a place", async ({ page, request }) => {
  bug("QA-12");
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "5", soldierIds: ["5"], slots: slots(hours(0, 23), "5") });
  const s = (await cc.call("GET", "/soldiers")).body.find((x: any) => x.id === "5");
  await cc.call("PUT", "/soldiers/5", { ...s, isActive: false });
  await enter(page, cc, "/schedule");
  const c = card(page, "תורן");
  await expect(c).toBeVisible();
  const full = await c.getByText("1/1").count();
  const named = await c.getByText("נדב").count();
  expect(full && !named, "card says 1/1 but shows no name").toBeFalsy();
});

test("QA-04 section commander is told why he cannot staff a duty", async ({ page, request }) => {
  bug("QA-04");
  await (await apiAs(request, CC)).call("POST", "/assignments", { date: ilDate(), taskId: "1", soldierIds: ["6", "7"], slots: slots(hours(7, 8), "6", "7") });
  await enter(page, await apiAs(request, SC1), "/schedule");
  const c = card(page, "סיור בוקר");
  await expect(c).toBeVisible();
  await expect(c.getByText("לא שובצו חיילים")).toHaveCount(0);
});

test("QA-16 session of a deleted soldier goes to login", async ({ page, request }) => {
  bug("QA-16");
  const soldier = await apiAs(request, SOLDIER);
  await (await apiAs(request, CC)).call("DELETE", "/soldiers/5");
  await enter(page, soldier, "/my-tasks");
  await expect(page).toHaveURL(/login/);
});

test("QA-08 two commanders editing the same duty: nobody's change disappears silently", async ({ page, request, browser }) => {
  bug("QA-08");
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "1", soldierIds: ["5"], slots: slots(hours(7, 8), "5") });
  const p2 = await (await browser.newContext()).newPage();
  await enter(page, cc, "/schedule");
  await enter(p2, await apiAs(request, SC1), "/schedule");
  for (const p of [page, p2]) await card(p, "סיור בוקר").getByRole("button", { name: "ערוך שיבוץ" }).click();
  await page.getByRole("checkbox", { name: /תומר/ }).check();
  await page.getByRole("button", { name: "שמור שיבוץ" }).click();
  await expect(card(page, "סיור בוקר").getByText("2/3")).toBeVisible();
  await p2.getByRole("checkbox", { name: /טאי/ }).check();
  await p2.getByRole("button", { name: "שמור שיבוץ" }).click();
  await expect(card(p2, "סיור בוקר").getByText("2/3")).toBeVisible();
  expect((await cc.call("GET", "/assignments")).body[0].soldierIds).toContain("6");
});

test("QA-11 the all-day duty 00:00–23:59 covers its last hour", async ({ page, request }) => {
  bug("QA-11");
  await enter(page, await apiAs(request, CC), "/schedule");
  await card(page, "תורן").getByRole("button", { name: "שבץ חיילים" }).click();
  await page.getByRole("checkbox", { name: /נדב/ }).check();
  await expect(page.getByRole("button", { name: "22:00", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "23:00", exact: true })).toBeVisible();
});

test("QA-26 after using a reset code the soldier is inside, not asked for a password again", async ({ page, request }) => {
  bug("QA-26");
  const code = (await (await apiAs(request, CC)).call("POST", "/auth/reset-code/create", { soldierId: "5" })).body.code;
  await page.goto("/login");
  await page.getByRole("button", { name: "שכחתי סיסמא" }).click();
  await page.getByPlaceholder("1234567").fill(SOLDIER);
  await page.getByRole("button", { name: "יש לי קוד" }).click();
  await page.locator("form input").nth(0).fill(code);
  await page.locator("form input").nth(1).fill("secret12");
  await page.locator("form input").nth(2).fill("secret12");
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByText("שלום, נדב")).toBeVisible();
});

test("QA-28 a duty with 11 of 12 hours uncovered is not shown as fully staffed", async ({ page, request }) => {
  bug("QA-28");
  const cc = await apiAs(request, CC);
  await cc.call("POST", "/assignments", { date: ilDate(), taskId: "4", soldierIds: ["5", "6"], slots: slots(["07:00"], "5", "6") });
  await enter(page, cc, "/schedule");
  const c = card(page, "שמירה בשער");
  await expect(c).toBeVisible();
  await expect(c.getByText("2/2")).toHaveCount(0);
});
