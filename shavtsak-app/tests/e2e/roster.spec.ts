/* eslint-disable @typescript-eslint/no-explicit-any */
// The new daily board, against the acceptance criteria of the night build (reports/round2/qa.md §7):
// coverage per hour, rest/overlap warnings with "assign anyway", copy with preview, share text,
// section scope, 409 on a stale save, date after midnight, honest errors.
import { apiAs, assignVia, board, CC, enter, expect, hours, ilDate, picker, SC1, SC2, SOLDIER, test } from "./helpers";
import type { Page } from "@playwright/test";

const today = () => ilDate();
const yesterday = () => ilDate(new Date(Date.now() - 864e5));
const all = (from: number, n: number, ...ids: string[]) => Object.fromEntries(hours(from, n).map(h => [h, ids]));

async function openTask(page: Page, task: string) {
  await board.row(page, task).click();
  await expect(picker(page).getByRole("heading", { name: task })).toBeVisible();
  return picker(page);
}

test("coverage per hour: two people for one hour of twelve is not 'full'", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "4", today(), { "07:00": ["5", "6"] });          // gate guard 07-19 needs 2
  await enter(page, cc, "/schedule");
  const row = board.row(page, "שמירה בשער");
  await expect(row).not.toContainText("מלא");
  await expect(row).toContainText("08:00");                            // the gap is named with its hours
  await expect(page.locator("main").getByRole("heading", { name: "להשלמה" })).toBeVisible();
});

test("hourly task: picking two soldiers splits the hours equally and covers every hour", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "1", today(), all(7, 8, "4"));                   // something on the board
  await enter(page, cc, "/schedule");
  const dlg = await openTask(page, "שמירה בשער");
  await dlg.getByRole("checkbox", { name: /^נדב אורן/ }).click();
  await dlg.getByRole("checkbox", { name: /^עידו גפן/ }).click();
  await expect(dlg.getByText("חולק שווה בשווה")).toBeVisible();
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await expect(page.getByText(/שמירה בשער: נשמר/)).toBeVisible();
  const a = (await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body.find((x: any) => x.taskId === "4");
  const staffed = a.slots.filter((s: any) => s.soldierIds.length).length;
  expect(staffed).toBe(12);                                            // every hour of 07-19 has someone
});

test("rest warning: the picker warns before picking, 'assign anyway' saves, the board keeps the warning", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "3", yesterday(), all(23, 8, "5"));              // night shift ends today 07:00
  await assignVia(cc, "2", today(), all(15, 8, "6"));
  await enter(page, cc, "/schedule");
  const dlg = await openTask(page, "סיור בוקר");                        // starts 07:00: no rest
  const nadav = dlg.getByRole("checkbox", { name: /^נדב אורן/ });
  await expect(nadav).toContainText(/מנוחה|חפיפה/);
  await nadav.click();
  const alert = dlg.getByRole("alert");
  await expect(alert).toBeVisible();
  await expect(nadav).toHaveAttribute("aria-checked", "false");        // not picked until confirmed
  await alert.getByRole("button", { name: "לשבץ בכל זאת" }).click();
  await expect(nadav).toHaveAttribute("aria-checked", "true");
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await expect(page.getByText(/סיור בוקר: נשמר/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("main").getByText(/נדב אורן, סיור בוקר/)).toBeVisible();
});

test("rest warning: 'do not assign' leaves the soldier out", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "3", yesterday(), all(23, 8, "5"));
  await assignVia(cc, "2", today(), all(15, 8, "6"));
  await enter(page, cc, "/schedule");
  const dlg = await openTask(page, "סיור בוקר");
  await dlg.getByRole("checkbox", { name: /^נדב אורן/ }).click();
  await dlg.getByRole("alert").getByRole("button", { name: "לא לשבץ" }).click();
  await expect(dlg.getByRole("checkbox", { name: /^נדב אורן/ })).toHaveAttribute("aria-checked", "false");
});

test("copy from yesterday: preview first, nothing saved before confirming, then the day is filled", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "1", yesterday(), all(7, 8, "4", "8"));
  await assignVia(cc, "2", yesterday(), all(15, 8, "7"));
  await enter(page, cc, "/schedule");
  await page.getByRole("button", { name: /^העתקה מ/ }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByText("שום דבר לא נשמר לפני האישור")).toBeVisible();
  await expect(dlg.getByText(/רועי דקל, עידו גפן|עידו גפן, רועי דקל/)).toBeVisible();
  expect((await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body).toHaveLength(0);
  await dlg.getByRole("button", { name: /^העתקת 3 אנשים/ }).click();
  await expect(page.getByText(/השיבוצים הועתקו \(3 אנשים\)/)).toBeVisible();
  await expect(board.row(page, "סיור בוקר")).toContainText("רועי דקל");
  await expect(board.row(page, "סיור ערב")).toContainText("גיא שקמה");
});

test("copy preview can leave out a soldier without rest", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "3", yesterday(), all(23, 8, "5"));            // ends today 07:00
  await assignVia(cc, "1", yesterday(), all(7, 8, "5", "4"));        // copying puts 5 on 07:00 today
  await assignVia(cc, "5", today(), all(0, 24, "8"));                // today not empty, so the header button shows
  await enter(page, cc, "/schedule");
  await page.getByRole("button", { name: "העתקה מיום קודם" }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByText(/ייצור אזהרה|ייצרו אזהרה/)).toBeVisible();
  await dlg.getByRole("checkbox", { name: /להשאיר בחוץ את מי שבלי מנוחה/ }).check();
  await expect(dlg.getByText(/לא יועתק: נדב אורן/)).toBeVisible();
  await dlg.getByRole("button", { name: /^העתקת/ }).click();
  await expect(board.row(page, "סיור בוקר")).toContainText("רועי דקל");
  await expect(board.row(page, "סיור בוקר")).not.toContainText("נדב אורן");
});

test("share: editable text with names and hours, missing people listed, no phones or personal numbers", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "1", today(), all(7, 8, "5", "6", "7"));
  await assignVia(cc, "3", today(), all(23, 8, "4"));
  await enter(page, cc, "/schedule");
  await page.getByRole("button", { name: "שיתוף" }).click();
  const text = await page.getByLabel("אפשר לערוך לפני השליחה").inputValue();
  for (const s of ["סיור בוקר", "נדב אורן", "תומר הדס", "גיא שקמה", "סיור לילה", "רועי דקל", "23:00"]) expect(text).toContain(s);
  expect(text).not.toMatch(/05\d-?\d{7}|100000\d/);                  // no phone, no personal number
  await expect(page.getByRole("dialog").getByText(/השבצ"ק עוד לא מלא/)).toBeVisible();
  await page.getByLabel("אפשר לערוך לפני השליחה").fill("הודעה ערוכה");
  await expect(page.getByLabel("אפשר לערוך לפני השליחה")).toHaveValue("הודעה ערוכה");
});

test("section scope: a section commander sees the whole company, edits only his own, the others survive his save", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "1", today(), all(7, 8, "6"));                  // section 2 soldier
  await enter(page, await apiAs(request, SC1), "/schedule");
  await expect(board.row(page, "סיור בוקר")).toContainText("תומר הדס");
  const dlg = await openTask(page, "סיור בוקר");
  await expect(dlg.getByText("ממחלקות אחרות")).toBeVisible();
  await expect(dlg.getByText(/רק המפקד שלו משנה/)).toBeVisible();
  await expect(dlg.getByRole("checkbox", { name: /^תומר הדס/ })).toHaveCount(0);
  await expect(dlg.getByRole("checkbox", { name: /^גיא שקמה/ })).toHaveCount(0);   // section 2: not offered
  await dlg.getByRole("checkbox", { name: /^נדב אורן/ }).click();
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await expect(page.getByText(/סיור בוקר: נשמר/)).toBeVisible();
  const a = (await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body[0];
  expect(new Set(a.soldierIds)).toEqual(new Set(["5", "6"]));
});

test("409: a save on a stale copy is refused, the newer roster is shown, nothing is lost silently", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "1", today(), all(7, 8, "5"));
  await enter(page, await apiAs(request, SC2), "/schedule");
  const dlg = await openTask(page, "סיור בוקר");
  await dlg.getByRole("checkbox", { name: /^גיא שקמה/ }).click();
  // meanwhile the company commander adds someone else
  const a = (await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body[0];
  expect((await cc.call("PUT", `/assignments/${a.id}`, { soldierIds: ["5", "4"], slots: [], version: a.version })).status).toBe(200);
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await expect(page.getByText("השיבוץ השתנה בינתיים")).toBeVisible();
  const now = (await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body[0];
  expect(new Set(now.soldierIds)).toEqual(new Set(["5", "4"]));       // the first save survived
  await expect(board.row(page, "סיור בוקר")).toContainText("רועי דקל");
});

test("after midnight the board opens on the Israeli date, not yesterday", async ({ page, request }) => {
  await page.clock.setFixedTime(new Date("2026-12-10T01:00:00+02:00"));
  await enter(page, await apiAs(request, CC), "/schedule");
  await expect(page.getByRole("button", { name: /10\/12/ })).toHaveAttribute("aria-current", "date");
});

test("failed loading says so and offers a retry, instead of an empty unit", async ({ page, request }) => {
  await page.route("**/api/tasks**", r => r.fulfill({ status: 500, body: "{}" }));
  await enter(page, await apiAs(request, CC), "/schedule");
  await expect(page.getByText("לא הצלחנו לטעון")).toBeVisible();
  await expect(page.getByText("עוד לא הוגדרו משימות")).toHaveCount(0);
  await page.unroute("**/api/tasks**");
  await page.getByRole("button", { name: "ניסיון נוסף" }).click();
  await expect(page.getByRole("button", { name: "שיבוץ לפי סדר השעות" })).toBeVisible();
});

test("my duties: night shift reads 23:00–07:00 and split hours read as two ranges (QA-09)", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "3", today(), all(23, 8, "5"));
  await assignVia(cc, "4", today(), { "07:00": ["5"], "17:00": ["5"] });
  await enter(page, await apiAs(request, SOLDIER), "/my-tasks");
  await expect(page.getByRole("button", { name: /סיור לילה/ })).toContainText("23:00–07:00");
  await expect(page.getByRole("button", { name: /שמירה בשער/ })).toContainText("07:00–08:00, 17:00–18:00");
});

test("deleting a scheduled task keeps its history, as the dialog says (QA-05)", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "1", "2026-01-01", all(7, 8, "5"));
  await enter(page, cc, "/tasks");
  const card = page.locator("div", { has: page.getByRole("heading", { name: "סיור בוקר" }) })
    .filter({ has: page.getByRole("button", { name: "מחק" }) }).last();
  await card.getByRole("button", { name: "מחק" }).click();
  await expect(page.getByText("שיבוצים שכבר נעשו יישמרו")).toBeVisible();
  await page.locator("div.fixed").getByRole("button", { name: "מחק" }).click();
  await expect(page.getByText(/עברה לארכיון/)).toBeVisible();
  expect((await cc.call("GET", "/assignments?from=2026-01-01&to=2026-01-01")).body).toHaveLength(1);
});

test("over-staffing: the picker lists each over-staffed hour, asks before saving, and the board names the hours", async ({ page, request }) => {
  const cc = await apiAs(request, CC);
  await assignVia(cc, "4", today(), all(7, 12, "4", "5"));             // something else on the board
  await enter(page, cc, "/schedule");
  const dlg = await openTask(page, "סיור בוקר");                        // patrol 07-15 needs 3
  for (const n of [/^נדב אורן/, /^עידו גפן/, /^רועי דקל/, /^תומר הדס/]) {
    const box = dlg.getByRole("checkbox", { name: n });
    await box.click();
    const anyway = dlg.getByRole("alert").getByRole("button", { name: "לשבץ בכל זאת" });
    if (await anyway.isVisible().catch(() => false)) await anyway.click();
  }
  const banner = dlg.getByRole("status").filter({ hasText: "יותר אנשים מהנדרש" });
  await expect(banner).toContainText("07:00 עד 08:00: משובצים 4, נדרש 3");
  await expect(banner).toContainText("14:00 עד 15:00: משובצים 4, נדרש 3");   // each hour on its own line
  await expect(banner.getByRole("listitem")).toHaveCount(8);
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  const ask = page.getByRole("dialog").filter({ hasText: "יותר אנשים מהנדרש" });
  await expect(ask).toBeVisible();
  await ask.getByRole("button", { name: "חזרה לעריכה" }).click();     // nothing saved yet
  let a = (await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body.find((x: any) => x.taskId === "1");
  expect(a).toBeUndefined();
  await dlg.getByRole("button", { name: /^שמירה/ }).click();
  await page.getByRole("dialog").filter({ hasText: "יותר אנשים מהנדרש" }).getByRole("button", { name: "לשמור בכל זאת" }).click();
  await expect(page.getByText(/סיור בוקר: נשמר/)).toBeVisible();
  a = (await cc.call("GET", `/assignments?from=${today()}&to=${today()}`)).body.find((x: any) => x.taskId === "1");
  expect(a.soldierIds).toHaveLength(4);
  const row = board.row(page, "סיור בוקר");
  await expect(row).toContainText("עודף 1 מ־07:00 עד 08:00");
  await expect(row).toContainText("ועוד 5 שעות עם עודף");
});
