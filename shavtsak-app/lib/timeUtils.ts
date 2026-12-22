/**
 * timeUtils.ts — פונקציות עזר לזמנים ושעות.
 * משמש ב-schedule/page.tsx וב-my-tasks/page.tsx.
 */

import { HourSlot } from "./types";

/**
 * תחילת כל מקטע של עד שעה, מתחילת המשימה: 07:30–15:30 → 07:30, 08:30 ... 14:30.
 * 23:59 נחשב לסוף היום; סוף שאינו אחרי ההתחלה = למחרת.
 * מקביל ל-task_hours בשרת (app/services/shift_time.py) — אותם מקרי בדיקה.
 */
export function generateHours(startTime: string, endTime: string): string[] {
  const minutes = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
  const start = minutes(startTime);
  let end = endTime === "23:59" ? 24 * 60 : minutes(endTime);
  if (end <= start) end += 24 * 60;
  const hours: string[] = [];
  for (let t = start; t < end; t += 60) {
    hours.push(`${String(Math.floor(t / 60) % 24).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`);
  }
  return hours;
}

/** הטווחים של חייל אחד לפי סדר המשמרת: "23:00–07:00", או "08:00–10:00, 12:00–13:00" */
export function soldierRange(slots: HourSlot[] | undefined, soldierId: string, startTime: string, endTime: string): string {
  if (!slots?.length) return `${startTime}–${endTime}`;
  const mine = slots.map(s => ({ hour: s.hour, soldierIds: s.soldierIds.filter(id => id === soldierId) }));
  return buildDisplayRows(mine, generateHours(startTime, endTime), endTime)
    .filter(r => r.soldierIds.length).map(r => `${r.from}–${r.to}`).join(", ");
}

/** בדיקה האם כל השעות משובצות עם אותם חיילים בדיוק */
export function isUniform(slots: HourSlot[], taskHours: string[]): boolean {
  if (!taskHours.length) return true;
  const hourMap: Record<string, string> = {};
  taskHours.forEach((h) => { hourMap[h] = ""; });
  slots.forEach((slot) => {
    if (hourMap[slot.hour] !== undefined)
      hourMap[slot.hour] = [...slot.soldierIds].sort().join(",");
  });
  const first = hourMap[taskHours[0]];
  return taskHours.every((h) => hourMap[h] === first);
}

export interface DisplayRow {
  from: string;
  to: string;
  soldierIds: string[];
}

/**
 * בונה שורות תצוגה — ממזג שעות רצופות עם אותם חיילים לטווח אחד.
 * לדוגמה: 08:00–10:00 חיילים [א, ב], 10:00–12:00 חיילים [ג]
 */
export function buildDisplayRows(
  slots: HourSlot[],
  taskHours: string[],
  taskEndTime: string
): DisplayRow[] {
  if (!taskHours.length) return [];
  const hourMap: Record<string, string[]> = {};
  taskHours.forEach((h) => { hourMap[h] = []; });
  slots.forEach((slot) => {
    if (hourMap[slot.hour] !== undefined) hourMap[slot.hour] = slot.soldierIds;
  });
  const rows: DisplayRow[] = [];
  let i = 0;
  while (i < taskHours.length) {
    const key = [...hourMap[taskHours[i]]].sort().join(",");
    let j = i + 1;
    while (j < taskHours.length && [...hourMap[taskHours[j]]].sort().join(",") === key) j++;
    const to = j < taskHours.length ? taskHours[j] : taskEndTime;
    rows.push({ from: taskHours[i], to, soldierIds: hourMap[taskHours[i]] });
    i = j;
  }
  return rows;
}
