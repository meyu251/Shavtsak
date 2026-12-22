from datetime import date as Date, timedelta
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app import models, permissions as perms, schemas
from app.auth import get_current_soldier
from app.database import get_db
from app.isolation import get_actor_company_id
from app.services import schedule as svc

router = APIRouter(tags=["assignments"])
MAX_RANGE_DAYS = 62


def conflict(code: str, message: str, a: models.Assignment | None) -> JSONResponse:
    """detail נשאר טקסט, כי מסכים קיימים מציגים אותו; code ו-current למסך החדש."""
    return JSONResponse(status_code=409, content={
        "detail": message, "code": code, "current": svc.to_out(a).model_dump(mode="json") if a else None})


def _task(task_id: str, company_id: str, db: Session) -> models.TaskTemplate:
    task = db.query(models.TaskTemplate).filter(models.TaskTemplate.id == task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="משימה לא נמצאה")
    perms.require(task.company_id == company_id, "אין הרשאה")
    return task


def _find(day: str, task_id: str, db: Session) -> models.Assignment | None:
    return db.query(models.Assignment).filter(models.Assignment.date == day, models.Assignment.taskId == task_id).first()


def _locked(assignment_id: str, company_id: str, db: Session) -> models.Assignment:
    """נועל את השורה, כך ששתי שמירות מקבילות מטופלות אחת אחרי השנייה והשנייה רואה את הגרסה החדשה."""
    a = db.query(models.Assignment).filter(models.Assignment.id == assignment_id).with_for_update().first()
    if not a:
        raise HTTPException(status_code=404, detail="שיבוץ לא נמצא")
    perms.require(a.task.company_id == company_id, "אין הרשאה")
    return a


@router.get("/assignments", response_model=List[schemas.AssignmentOut])
def get_assignments(
    date: Optional[Date] = Query(None),
    from_: Optional[Date] = Query(None, alias="from"),
    to: Optional[Date] = Query(None),
    db: Session = Depends(get_db),
    actor: models.Soldier = Depends(get_current_soldier),
):
    company_id = get_actor_company_id(actor, db)
    if company_id is None:
        return []
    if date:
        from_ = to = date
    if (from_ is None) != (to is None):
        raise HTTPException(status_code=422, detail="יש לשלוח גם from וגם to")
    if from_ and not timedelta(0) <= to - from_ < timedelta(days=MAX_RANGE_DAYS):
        raise HTTPException(status_code=422, detail=f"טווח של עד {MAX_RANGE_DAYS} ימים")
    rows = svc.load_assignments(company_id, db, from_ and str(from_), to and str(to))
    return [svc.to_out(a) for a in rows]


@router.post("/assignments", response_model=schemas.AssignmentOut)
def add_assignment(body: schemas.AssignmentCreate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    company_id = svc.company_of(actor, db)
    task = _task(body.taskId, company_id, db)
    if task.archived_at is not None:
        raise HTTPException(status_code=409, detail="המשימה הועברה לארכיון")
    slots = svc.merge_scope({}, svc.requested_slots(task, body.soldierIds, body.slots), svc.editable_ids(actor, company_id, db), db)
    a = models.Assignment(date=str(body.date), task=task, version=1, updated_by=actor.id)
    svc.write_slots(a, slots)
    db.add(a)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        existing = _find(str(body.date), body.taskId, db)
        if existing is None:
            raise
        return conflict("already_exists", "מישהו כבר שיבץ את המשימה הזו. הלוח התעדכן", existing)
    return svc.to_out(a, svc.check_draft(company_id, a.date, task, slots, db))


@router.put("/assignments/{assignment_id}", response_model=schemas.AssignmentOut)
def update_assignment(assignment_id: str, body: schemas.AssignmentUpdate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    company_id = svc.company_of(actor, db)
    a = _locked(assignment_id, company_id, db)
    if body.version is not None and body.version != a.version:
        return conflict("version_conflict", "השיבוץ השתנה בינתיים. בדוק את הגרסה העדכנית ושמור שוב", a)
    slots = svc.merge_scope(svc.current_slots(a), svc.requested_slots(a.task, body.soldierIds, body.slots),
                            svc.editable_ids(actor, company_id, db, a), db)
    svc.replace_slots(a, slots, actor, db)
    db.commit()
    return svc.to_out(a, svc.check_draft(company_id, a.date, a.task, slots, db))


@router.delete("/assignments/{assignment_id}")
def delete_assignment(assignment_id: str, version: Optional[int] = Query(None), db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    company_id = svc.company_of(actor, db)
    a = _locked(assignment_id, company_id, db)
    if version is not None and version != a.version:
        return conflict("version_conflict", "השיבוץ השתנה בינתיים. בדוק את הגרסה העדכנית ושמור שוב", a)
    perms.require({s.soldier_id for s in a.soldiers} <= svc.editable_ids(actor, company_id, db, a),
                  "בשיבוץ יש חיילים ממחלקה אחרת. אפשר להסיר רק את שלך")
    db.delete(a)
    db.commit()
    return {"ok": True}


# ── עזרי תכנון ───────────────────────────────────────────────────────────────

@router.get("/schedule/context", response_model=schemas.DayContextOut)
def get_context(date: Date, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    return svc.day_context(svc.company_of(actor, db), str(date), db)


@router.post("/schedule/check", response_model=List[schemas.WarningOut])
def check(body: schemas.AssignmentCreate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    """אזהרות לפני שמירה. לא שומר כלום ולא חוסם."""
    company_id = svc.company_of(actor, db)
    task = _task(body.taskId, company_id, db)
    perms.require(set(body.soldierIds) | {x for s in body.slots for x in s.soldierIds}
                  <= set(svc.company_soldier_ids(company_id, db)), "אחד החיילים לא שייך ליחידה שלך")
    return svc.check_draft(company_id, str(body.date), task, svc.requested_slots(task, body.soldierIds, body.slots), db)


@router.post("/schedule/copy", response_model=schemas.CopyOut)
def copy(body: schemas.CopyIn, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    if body.fromDate == body.toDate:
        raise HTTPException(status_code=422, detail="בחר שני ימים שונים")
    try:
        return svc.copy_day(actor, svc.company_of(actor, db), str(body.fromDate), str(body.toDate), db,
                            dry_run=body.dryRun, skip_short_rest=body.skipShortRest)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="מישהו שיבץ ביום הזה באותו רגע. רענן ונסה שוב")
