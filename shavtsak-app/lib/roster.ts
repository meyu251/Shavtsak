/**
 * roster.ts — חישובי תצוגה של השבצ"ק, בלי מסך ובלי שרת.
 *
 * כאן: כיסוי לכל שעה, חלוקה שווה של משימה שעתית, טווחי שעות בעברית ("15:00 עד 23:00")
 * לא כאן: אזהרות מנוחה וחפיפה ושעות עומס. אותן מחשב רק השרת (/schedule/context, /schedule/check);
 * הקובץ הזה רק מנסח אותן.
 */

import { HourSlot, TaskTemplate } from "./types";
import { generateHours } from "./timeUtils";

const DAY = 24 * 60;

function toMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + (m || 0);
}

function clock(minutes: number): string {
  const m = ((minutes % DAY) + DAY) % DAY;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** אורך המשמרת בדקות. 23:59 = חצות; סוף שאינו אחרי ההתחלה = למחרת (כמו generateHours והשרת) */
export function shiftMinutes(startTime: string, endTime: string): number {
  const start = toMinutes(startTime);
  let end = endTime === "23:59" ? DAY : toMinutes(endTime);
  if (end <= start) end += DAY;
  return end - start;
}

/** שעת סוף לתצוגה: 23:59 מוצג כ-24:00 כדי שלא ייראה כמו דקה לפני הסוף */
function endLabel(endTime: string): string {
  return endTime === "23:59" ? "24:00" : endTime;
}

/** טווח שעות בשורה עברית: "15:00 עד 23:00". במילים ולא במקף, כי מקף בין שעות נקרא הפוך ב-RTL */
export function formatRange(from: string, to: string): string {
  return `${from} עד ${endLabel(to)}`;
}

/** תחילת כל מקטע שעה של המשימה עם הסוף שלו (המקטע האחרון יכול להיות קצר משעה) */
export function taskBlocks(task: Pick<TaskTemplate, "startTime" | "endTime">): { hour: string; from: string; to: string }[] {
  const start = toMinutes(task.startTime);
  const end = start + shiftMinutes(task.startTime, task.endTime);
  return generateHours(task.startTime, task.endTime).map((hour, i) => {
    const blockEnd = Math.min(start + (i + 1) * 60, end);
    const to = blockEnd === end ? task.endTime : clock(blockEnd);
    return { hour, from: hour, to };
  });
}

export interface Gap {
  from: string;
  to: string;
  /** כמה אנשים חסרים בטווח הזה */
  missing: number;
}

export interface Coverage {
  /** לכל מקטע שעה: כמה משובצים וכמה חסרים */
  blocks: { hour: string; from: string; to: string; count: number; missing: number }[];
  /** החוסר הגדול ביותר בשעה כלשהי. 0 = המשימה מלאה */
  missing: number;
  /** טווחים רצופים עם אותו חוסר */
  gaps: Gap[];
  /** חסר רק בחלק מהשעות */
  partial: boolean;
}

/** כיסוי המשימה לפי השעות. משימה בלי שיבוץ: כל השעות חסרות */
export function coverage(task: Pick<TaskTemplate, "startTime" | "endTime" | "requiredCount">, slots: HourSlot[] | undefined): Coverage {
  const byHour = new Map((slots ?? []).map(s => [s.hour, new Set(s.soldierIds).size]));
  const blocks = taskBlocks(task).map(b => {
    const count = byHour.get(b.hour) ?? 0;
    return { ...b, count, missing: Math.max(0, task.requiredCount - count) };
  });
  const gaps: Gap[] = [];
  for (const b of blocks) {
    if (!b.missing) continue;
    const last = gaps[gaps.length - 1];
    if (last && last.to === b.from && last.missing === b.missing) last.to = b.to;
    else gaps.push({ from: b.from, to: b.to, missing: b.missing });
  }
  const missing = blocks.reduce((m, b) => Math.max(m, b.missing), 0);
  return { blocks, missing, gaps, partial: missing > 0 && blocks.some(b => b.missing < missing) };
}

/**
 * חלוקה שווה של משימה שעתית בין החיילים שנבחרו, בשעות שלמות ורצופות ככל האפשר.
 * עד כמות הנדרשים: כל אחד מקבל את כל השעות. יותר מזה: סך המקומות (נדרשים × שעות) מתחלק שווה,
 * וחייל יכול לקבל שני טווחים (סוף המשמרת ותחילתה), אף פעם לא אותה שעה פעמיים.
 * מחזיר slot לכל שעה של המשימה, לפי סדר המשמרת.
 */
export function splitEvenly(task: Pick<TaskTemplate, "startTime" | "endTime" | "requiredCount">, soldierIds: string[]): HourSlot[] {
  const hours = generateHours(task.startTime, task.endTime);
  const ids = [...new Set(soldierIds)];
  const need = Math.max(1, task.requiredCount);
  if (ids.length <= need) return hours.map(hour => ({ hour, soldierIds: [...ids] }));
  const perHour: string[][] = hours.map(() => []);
  const seats = need * hours.length;
  let pos = 0;
  ids.forEach((id, i) => {
    const end = Math.round((seats * (i + 1)) / ids.length);
    for (; pos < end; pos++) perHour[pos % hours.length].push(id);
  });
  return hours.map((hour, i) => ({ hour, soldierIds: perHour[i] }));
}

/** הטווחים של חייל אחד במשימה, לפי סדר המשמרת. בלי שעות בכלל: ריק */
export function soldierRanges(task: Pick<TaskTemplate, "startTime" | "endTime">, slots: HourSlot[] | undefined, soldierId: string): { from: string; to: string }[] {
  const mine = new Set((slots ?? []).filter(s => s.soldierIds.includes(soldierId)).map(s => s.hour));
  const out: { from: string; to: string }[] = [];
  for (const b of taskBlocks(task)) {
    if (!mine.has(b.hour)) continue;
    const last = out[out.length - 1];
    if (last && last.to === b.from) last.to = b.to;
    else out.push({ from: b.from, to: b.to });
  }
  return out;
}

/** שורות תצוגה: טווחים רצופים עם אותם אנשים. משימה שכל השעות בה זהות = שורה אחת */
export function rosterRows(task: Pick<TaskTemplate, "startTime" | "endTime">, slots: HourSlot[] | undefined): { from: string; to: string; soldierIds: string[] }[] {
  const byHour = new Map((slots ?? []).map(s => [s.hour, s.soldierIds]));
  const rows: { from: string; to: string; soldierIds: string[]; key: string }[] = [];
  for (const b of taskBlocks(task)) {
    const ids = byHour.get(b.hour) ?? [];
    const key = [...ids].sort().join(",");
    const last = rows[rows.length - 1];
    if (last && last.key === key) last.to = b.to;
    else rows.push({ from: b.from, to: b.to, soldierIds: [...ids], key });
  }
  return rows.map(r => ({ from: r.from, to: r.to, soldierIds: r.soldierIds }));
}

function missingText(n: number): string {
  return n === 1 ? "חסר 1" : `חסרים ${n}`;
}

/** תווית מצב קצרה למשימה: "מלא", "חסר 1", "חסרים 3" */
export function statusLabel(missing: number): string {
  return missing ? missingText(missing) : "מלא";
}

/** תיאור חוסר בחלק מהשעות: "חסר 1 מ־01:00 עד 04:00" */
export function gapText(gap: Gap): string {
  return `${missingText(gap.missing)} מ־${formatRange(gap.from, gap.to)}`;
}

