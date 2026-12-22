/** dates.ts — תאריכים כטקסט "YYYY-MM-DD" לפי השעון המקומי. לא להשתמש ב-toISOString: הוא מחזיר את התאריך ב-UTC. */

function format(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function parseDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayStr(): string {
  return format(new Date());
}

export function addDays(dateStr: string, days: number): string {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() + days);
  return format(d);
}

/** יום ראשון של השבוע */
export function getWeekStart(dateStr: string): string {
  return addDays(dateStr, -parseDate(dateStr).getDay());
}
