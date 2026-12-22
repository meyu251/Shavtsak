"""schedule.py — כללי השיבוץ, במקום אחד. ה-router רק מתרגם HTTP."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import date as Date, timedelta
from fastapi import HTTPException
from sqlalchemy.orm import Session, selectinload
from app import models, permissions as perms, schemas
from app.isolation import company_soldier_ids, get_actor_company_id
from app.services import shift_time as st

# אזהרת מנוחה: פחות מזה בין סוף משימה לתחילת הבאה (החלטה 6). ערך אחד, להחלפה באלגוריתם עתידי
MIN_REST_HOURS = 4
Slots = dict[str, list[str]]  # שעה → חיילים, לפי סדר


def load_assignments(company_id: str, db: Session, first: str | None = None, last: str | None = None) -> list[models.Assignment]:
    q = db.query(models.Assignment).join(models.TaskTemplate).filter(models.TaskTemplate.company_id == company_id)
    if first:
        q = q.filter(models.Assignment.date >= first)
    if last:
        q = q.filter(models.Assignment.date <= last)
    return q.options(
        selectinload(models.Assignment.soldiers), selectinload(models.Assignment.task),
        selectinload(models.Assignment.hour_slots).selectinload(models.HourSlot.soldiers),
    ).order_by(models.Assignment.date, models.Assignment.id).all()


def company_of(actor: models.Soldier, db: Session) -> str:
    perms.require(perms.can_schedule(actor), "אין הרשאה לשבץ")
    company_id = get_actor_company_id(actor, db)
    perms.require(company_id is not None, "לא משויך לפלוגה")
    return company_id


def own_section_only(actor: models.Soldier) -> bool:
    return perms.is_section_commander(actor) and "schedule" not in perms.extras(actor)


def editable_ids(actor: models.Soldier, company_id: str, db: Session, a: models.Assignment | None = None) -> set[str]:
    """
    את מי מותר לשבץ או להסיר. מפקד מחלקה (בלי הרשאת שיבוץ נוספת): רק את המחלקה שלו.
    מי שמשבץ את כל הפלוגה יכול גם להסיר מ-a חייל שכבר עזב אותה.
    """
    members = set(company_soldier_ids(company_id, db))
    if a is not None and not own_section_only(actor):
        members |= {s.soldier_id for s in a.soldiers}
    if own_section_only(actor):
        own = {r[0] for r in db.query(models.Soldier.id).filter(models.Soldier.sectionId == actor.sectionId)}
        return members & own
    return members


# ── שמירה ───────────────────────────────────────────────────────────────────

def current_slots(a: models.Assignment) -> Slots:
    """שיבוץ ישן בלי פירוט שעות נחשב לכל שעות המשימה."""
    if a.hour_slots:
        return {s.hour: [x.soldier_id for x in s.soldiers] for s in a.hour_slots}
    ids = [x.soldier_id for x in a.soldiers]
    return {h: list(ids) for h in st.task_hours(a.task.startTime, a.task.endTime)} if ids else {}


def requested_slots(task: models.TaskTemplate, soldier_ids: list[str], slots: list[schemas.HourSlotIn]) -> Slots:
    """הפירוט השעתי הוא האמת. רשימה כללית בלבד = כל שעות המשימה."""
    hours = st.task_hours(task.startTime, task.endTime)
    if not any(s.soldierIds for s in slots):
        return {h: list(dict.fromkeys(soldier_ids)) for h in hours} if soldier_ids else {}
    out: Slots = {h: [] for h in hours}
    for slot in slots:
        hour = st.canonical_hour(slot.hour, hours)
        if hour is None:
            if slot.soldierIds:
                raise HTTPException(status_code=422, detail=f"השעה {slot.hour} לא בשעות המשימה")
            continue
        out[hour] = list(dict.fromkeys(out[hour] + slot.soldierIds))
    if set(soldier_ids) - {x for ids in out.values() for x in ids}:
        raise HTTPException(status_code=422, detail="יש חייל שנבחר בלי שעות. בחר לו שעות או הסר אותו")
    return {h: ids for h, ids in out.items()}


def merge_scope(old: Slots, new: Slots, editable: set[str], db: Session) -> Slots:
    """
    מחיל רק שינויים בחיילים שמותר לערוך; כל השאר נשארים בדיוק כמו שהיו, גם אם לא נשלחו.
    חייל שאינו בתחום ולא היה בשיבוץ — שגיאה ולא התעלמות.
    """
    before = {x for ids in old.values() for x in ids}
    after = {x for ids in new.values() for x in ids}
    perms.require(after - before <= editable, "אפשר לשבץ רק חיילים שלך")
    if db.query(models.Soldier).filter(models.Soldier.id.in_(after - before), models.Soldier.isActive.is_(False)).first():
        raise HTTPException(status_code=422, detail="אי אפשר לשבץ חייל לא פעיל")
    kept = {h: [x for x in ids if x not in editable] for h, ids in old.items()}
    hours = list(dict.fromkeys([*new, *(h for h in kept if kept[h])]))
    return {h: kept.get(h, []) + [x for x in new.get(h, []) if x in editable] for h in hours}


def write_slots(a: models.Assignment, slots: Slots) -> None:
    everyone = list(dict.fromkeys(x for ids in slots.values() for x in ids))
    a.soldiers = [models.AssignmentSoldier(soldier_id=x) for x in everyone]
    a.hour_slots = [models.HourSlot(hour=h, soldiers=[models.HourSlotSoldier(soldier_id=x) for x in ids])
                    for h, ids in slots.items()] if everyone else []


def replace_slots(a: models.Assignment, slots: Slots, actor: models.Soldier, db: Session) -> None:
    a.soldiers.clear()
    a.hour_slots.clear()
    db.flush()  # מוחקים לפני שמוסיפים, בגלל אילוצי הייחודיות
    write_slots(a, slots)
    a.version += 1
    a.updated_by = actor.id


# ── משמרות, אזהרות ועומס ─────────────────────────────────────────────────────

@dataclass
class Shift:
    soldier_id: str
    key: tuple[str, str]  # (תאריך, משימה)
    task_name: str
    start: object
    end: object


def shifts_of(day: str, task: models.TaskTemplate, slots: Slots) -> list[Shift]:
    per: dict[str, list] = defaultdict(list)
    for hour, ids in slots.items():
        iv = st.slot_interval(day, task.startTime, task.endTime, hour)
        if iv:
            for x in ids:
                per[x].append(iv)
    return [Shift(x, (day, task.id), task.name, a, b) for x, ivs in per.items() for a, b in st.merge(ivs)]


def shift_out(s: Shift) -> schemas.ShiftOut:
    return schemas.ShiftOut(date=s.key[0], taskId=s.key[1], taskName=s.task_name,
                            start=s.start.isoformat(timespec="minutes"), end=s.end.isoformat(timespec="minutes"))


def warnings_for(shifts: list[Shift], keys: set[tuple[str, str]]) -> list[schemas.WarningOut]:
    """חפיפה או מנוחה קצרה בין שתי משימות שונות, כשלפחות אחת מהן ב-keys. זוג מופיע פעם אחת."""
    out, per = [], defaultdict(list)
    for s in shifts:
        per[s.soldier_id].append(s)
    for sid, mine in per.items():
        mine.sort(key=lambda s: (s.start, s.end))
        for i, a in enumerate(mine):
            for b in mine[i + 1:]:
                if a.key == b.key or not ({a.key, b.key} & keys):
                    continue
                gap = (b.start - a.end).total_seconds() / 3600
                if gap >= MIN_REST_HOURS:
                    continue
                out.append(schemas.WarningOut(soldierId=sid, type="overlap" if gap < 0 else "rest",
                                              restHours=None if gap < 0 else round(gap, 2),
                                              first=shift_out(a), second=shift_out(b)))
    return out


def around(day: str, before: int, after: int) -> tuple[str, str]:
    d = Date.fromisoformat(day)
    return str(d - timedelta(days=before)), str(d + timedelta(days=after))


def all_shifts(assignments: list[models.Assignment]) -> list[Shift]:
    return [s for a in assignments for s in shifts_of(a.date, a.task, current_slots(a))]


def check_draft(company_id: str, day: str, task: models.TaskTemplate, slots: Slots, db: Session) -> list[schemas.WarningOut]:
    """אזהרות לשיבוץ מוצע, מול כל שאר המשימות באותו יום, ביום שלפניו וביום שאחריו."""
    key = (day, task.id)
    others = [a for a in load_assignments(company_id, db, *around(day, 1, 1)) if (a.date, a.taskId) != key]
    return warnings_for(all_shifts(others) + shifts_of(day, task, slots), {key})


def day_context(company_id: str, day: str, db: Session) -> schemas.DayContextOut:
    """
    כל מה שמסך השיבוץ צריך ליום אחד.
    עומס = סכום שעות פשוט ב-7 ימי שבצ"ק שנגמרים ביום הזה (החלטה 7). אלגוריתם הוגנות עתידי יחליף את החישוב הזה.
    """
    first, last = around(day, 6, 1)
    assignments = load_assignments(company_id, db, first, last)
    shifts = all_shifts(assignments)
    loads: dict[str, schemas.LoadOut] = {
        sid: schemas.LoadOut(soldierId=sid) for sid in sorted(company_soldier_ids(company_id, db))}
    near = {d for d in around(day, 1, 1)} | {day}
    for s in shifts:
        load = loads.get(s.soldier_id)
        if load is None:
            continue
        if s.key[0] <= day:
            load.hours += (s.end - s.start).total_seconds() / 3600
        if s.key[0] in near:
            load.shifts.append(shift_out(s))
    for load in loads.values():
        load.shifts.sort(key=lambda s: s.start)
    today = [a for a in assignments if a.date == day]
    return schemas.DayContextOut(
        date=day, loadFrom=first, minRestHours=MIN_REST_HOURS, assignments=[to_out(a) for a in today],
        warnings=warnings_for(shifts, {(a.date, a.taskId) for a in today}), soldiers=list(loads.values()))


def _slot_order(task: models.TaskTemplate):
    """לפי סדר המשמרת: 23:00 לפני 00:00. שעה שכבר לא במשימה — בסוף."""
    hours = st.task_hours(task.startTime, task.endTime)
    return lambda s: (hours.index(s.hour), "") if s.hour in hours else (len(hours), s.hour)


def to_out(a: models.Assignment, warnings: list[schemas.WarningOut] | None = None) -> schemas.AssignmentOut:
    return schemas.AssignmentOut(
        id=a.id, date=a.date, taskId=a.taskId, version=a.version,
        soldierIds=[s.soldier_id for s in a.soldiers],
        slots=[schemas.HourSlotOut(hour=s.hour, soldierIds=[x.soldier_id for x in s.soldiers])
               for s in sorted(a.hour_slots, key=_slot_order(a.task))],
        warnings=warnings)


# ── העתקת יום ───────────────────────────────────────────────────────────────

def copy_day(actor: models.Soldier, company_id: str, source: str, target: str, db: Session,
             dry_run: bool = False, skip_short_rest: bool = False) -> schemas.CopyOut:
    """
    מעתיק לימים ריקים בלבד: משימה שכבר יש לה שיבוץ ביעד לא נדרסת אלא מדווחת כ-skipped.
    dry_run: מחשב הכול ולא שומר כלום. skip_short_rest: חייל עם אזהרת חפיפה או מנוחה לא מועתק למשימה
    שגרמה לה (אם שתי המשימות מועתקות — מהמאוחרת). תצוגה מקדימה ושמירה עם אותן אפשרויות מחזירות אותו plan.
    """
    allowed = editable_ids(actor, company_id, db)
    active = {r[0] for r in db.query(models.Soldier.id).filter(
        models.Soldier.id.in_(allowed), models.Soldier.isActive.is_(True))}
    taken = {a.taskId for a in load_assignments(company_id, db, target, target)}
    out = schemas.CopyOut(dryRun=dry_run)
    plan: dict[str, tuple[models.TaskTemplate, Slots]] = {}
    for a in load_assignments(company_id, db, source, source):
        if a.task.archived_at is not None:
            out.skipped.append(schemas.CopySkip(taskId=a.taskId, reason="archived"))
            continue
        if a.taskId in taken:
            out.skipped.append(schemas.CopySkip(taskId=a.taskId, reason="exists"))
            continue
        hours = st.task_hours(a.task.startTime, a.task.endTime)
        slots: Slots = {h: [] for h in hours}
        for h, ids in current_slots(a).items():
            hour = st.canonical_hour(h, hours)
            for x in ids:
                if x not in active:
                    out.dropped.append(schemas.CopyDrop(taskId=a.taskId, soldierId=x, reason="inactive" if x in allowed else "not_allowed"))
                elif hour and x not in slots[hour]:
                    slots[hour].append(x)
        plan[a.taskId] = (a.task, slots)

    around_target = [a for a in load_assignments(company_id, db, *around(target, 1, 1))]

    def plan_warnings() -> list[schemas.WarningOut]:
        planned_shifts = [s for task, slots in plan.values() for s in shifts_of(target, task, slots)]
        return warnings_for(all_shifts(around_target) + planned_shifts, {(target, t) for t in plan})

    warnings = plan_warnings()
    if skip_short_rest and warnings:
        for w in warnings:
            # מוציאים מהמשימה המועתקת; אם שתיהן מועתקות — מהשנייה בזמן
            key = next(k for k in (w.second, w.first) if k.date == target and k.taskId in plan)
            slots = plan[key.taskId][1]
            if any(w.soldierId in ids for ids in slots.values()):
                for ids in slots.values():
                    if w.soldierId in ids:
                        ids.remove(w.soldierId)
                out.dropped.append(schemas.CopyDrop(taskId=key.taskId, soldierId=w.soldierId, reason="rest"))
        warnings = plan_warnings()

    for task_id, (task, slots) in list(plan.items()):
        if not any(slots.values()):
            out.skipped.append(schemas.CopySkip(taskId=task_id, reason="empty"))
            del plan[task_id]
    out.dropped = list({(d.taskId, d.soldierId): d for d in out.dropped}.values())
    plan = dict(sorted(plan.items(), key=lambda kv: (kv[1][0].startTime, kv[0])))  # סדר קבוע: לפי שעת התחלה
    out.planned = [schemas.PlannedOut(taskId=t, soldierIds=list(dict.fromkeys(x for ids in slots.values() for x in ids)),
                                      slots=[schemas.HourSlotOut(hour=h, soldierIds=ids) for h, ids in slots.items() if ids])
                   for t, (task, slots) in plan.items()]
    out.warnings = warnings  # משימה שהתרוקנה לא מייצרת משמרות, ולכן גם לא אזהרות
    if dry_run:
        return out
    created = []
    for task, slots in plan.values():
        new = models.Assignment(date=target, task=task, version=1, updated_by=actor.id)
        write_slots(new, slots)
        db.add(new)
        created.append(new)
    db.commit()
    out.created = [to_out(a) for a in created]
    return out


def drop_future(soldier_ids: list[str], company_id: str, db: Session) -> None:
    """מחלקה שעזבה את הפלוגה: מסירים את חייליה משיבוצים מהיום והלאה. העבר נשאר."""
    for a in load_assignments(company_id, db, str(st.today())):
        if any(s.soldier_id in soldier_ids for s in a.soldiers):
            a.soldiers = [s for s in a.soldiers if s.soldier_id not in soldier_ids]
            for slot in a.hour_slots:
                slot.soldiers = [s for s in slot.soldiers if s.soldier_id not in soldier_ids]
            a.version += 1
