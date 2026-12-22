"""
shift_time.py — חישובי זמן של משמרות. מקביל ל-shavtsak-app/lib/timeUtils.ts; אותם מקרי בדיקה בשני הצדדים.

שעה בשיבוץ ("hour") = תחילת מקטע של עד 60 דקות, מתחילת המשימה: 07:30-15:30 → 07:30, 08:30 ... 14:30.
23:59 נחשב לסוף היום (24:00). סוף שאינו אחרי ההתחלה = למחרת. התאריך של משמרת הוא יום ההתחלה שלה.
הזמנים הם שעון ישראל בלי אזור זמן, ולכן בלילות של מעבר שעון המשך מחושב לפי השעון שעל הקיר.
"""
from datetime import date as Date, datetime, time, timedelta
from zoneinfo import ZoneInfo

ISRAEL = ZoneInfo("Asia/Jerusalem")
Interval = tuple[datetime, datetime]

def today() -> Date:
    return datetime.now(ISRAEL).date()


def _minutes(hhmm: str) -> int:
    h, m = map(int, hhmm.split(":"))
    return h * 60 + m


def task_bounds(start: str, end: str) -> tuple[int, int]:
    """דקות מתחילת היום; הסוף יכול לעבור את 1440."""
    s, e = _minutes(start), _minutes(end)
    if e == 23 * 60 + 59:
        e = 24 * 60
    return s, e if e > s else e + 24 * 60


def _label(minutes: int) -> str:
    return f"{minutes // 60 % 24:02d}:{minutes % 60:02d}"


def task_hours(start: str, end: str) -> list[str]:
    s, e = task_bounds(start, end)
    return [_label(m) for m in range(s, e, 60)]


def canonical_hour(hour: str, hours: list[str]) -> str | None:
    """מתאים גם "07:00" ישן למקטע "07:30" (לכל שעה יש מקטע אחד לכל היותר)."""
    if hour in hours:
        return hour
    return next((h for h in hours if h[:2] == hour[:2]), None)


def slot_interval(day: str, start: str, end: str, hour: str) -> Interval | None:
    """מתי מקטע מתחיל ונגמר בפועל. None אם הוא כבר לא בשעות המשימה."""
    hours = task_hours(start, end)
    hour = canonical_hour(hour, hours)
    if hour is None:
        return None
    s, e = task_bounds(start, end)
    begin = s + 60 * hours.index(hour)
    midnight = datetime.combine(Date.fromisoformat(day), time())
    return midnight + timedelta(minutes=begin), midnight + timedelta(minutes=min(begin + 60, e))


def merge(intervals: list[Interval]) -> list[Interval]:
    out: list[Interval] = []
    for a, b in sorted(intervals):
        if out and a <= out[-1][1]:
            out[-1] = (out[-1][0], max(b, out[-1][1]))
        else:
            out.append((a, b))
    return out
