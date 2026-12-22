from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session, selectinload
from typing import List
from app.database import get_db
from app import models, schemas
from app.auth import get_current_soldier
from app.isolation import get_visible_soldier_ids, get_actor_company_id
from app import audit, permissions as perms
import uuid

router = APIRouter(prefix="/soldiers", tags=["soldiers"])


# מוסתר ממי שאינו רשאי לראות פרטים מלאים. כתובת אינה ברשימה: כל הפלוגה רואה אותה (טרמפים)
SENSITIVE = ("personalNumber", "idNumber", "birthDate", "email")


def soldier_to_out(s: models.Soldier, viewer: models.Soldier) -> schemas.SoldierOut:
    """פרטים אישיים והרשאות נשלחים רק למי שרשאי לראות אותם; לאחרים None / רשימה ריקה."""
    out = _full(s)
    if not perms.can_see_full_details(viewer, s):
        for field in SENSITIVE:
            setattr(out, field, None)
        out.extraPermissions = []
    return out


def _full(s: models.Soldier) -> schemas.SoldierOut:
    return schemas.SoldierOut(
        id=s.id, firstName=s.firstName, lastName=s.lastName,
        phone=s.phone, role=s.role, rank=s.rank, isActive=s.isActive,
        sectionId=s.sectionId, personalNumber=s.personalNumber,
        idNumber=s.idNumber, address=s.address, birthDate=s.birthDate,
        permissionLevel=s.permissionLevel,
        extraPermissions=[ep.permission for ep in s.extra_permissions],
        email=s.email,
        managedCompanyId=s.managed_company_id,
        unitIsAuto=bool(s.section and s.section.company and s.section.company.is_auto),
    )


def identifier_match(value: str):
    return (models.Soldier.personalNumber == value) | (models.Soldier.idNumber == value)


def _clean(v):
    """מחרוזת ריקה → None. שדות ייחודיים (מייל) לא יכולים להכיל "" אצל כמה חיילים."""
    if v is None:
        return None
    v = v.strip()
    return v or None


def _soldier_company_id(section_id, actor: models.Soldier, db: Session, fallback=None):
    """הפלוגה של חייל: של המחלקה שלו, ואם אין מחלקה — הקיימת / של מי שמוסיף אותו."""
    if section_id:
        section = db.query(models.Section).filter(models.Section.id == section_id).first()
        if section and section.company_id:
            return section.company_id
    return fallback or get_actor_company_id(actor, db)


def _normalize_and_check(body, db: Session, soldier_id: str | None = None):
    """מנקה שדות מזהים ובודק שלא שייכים לחייל אחר. הכניסה מחפשת בשתי העמודות, ולכן גם הבדיקה."""
    body.email = _clean(body.email)
    body.personalNumber = _clean(body.personalNumber)
    body.idNumber = _clean(body.idNumber)
    for value, label in ((body.personalNumber, "מספר אישי"), (body.idNumber, "תעודת זהות"), (body.email, "מייל")):
        if value is None:
            continue
        cond = models.Soldier.email == value if label == "מייל" else identifier_match(value)
        q = db.query(models.Soldier).filter(cond)
        if soldier_id:
            q = q.filter(models.Soldier.id != soldier_id)
        if q.first():
            raise HTTPException(status_code=409, detail=f"{label} זה כבר רשום לחייל אחר")


VALID_LEVELS = {"soldier", "section_commander", "company_commander"}
VALID_EXTRAS = {"extended_data", "management", "schedule", "tasks"}


def _check_assignment_fields(actor: models.Soldier, body, db: Session, target: models.Soldier | None):
    """
    בודק שדות "רגישים": מחלקה, רמת הרשאה, פלוגה מנוהלת והרשאות נוספות.
    target=None → הוספת חייל חדש.
    """
    old_section = target.sectionId if target else None
    old_level = target.permissionLevel if target else "soldier"
    old_managed = target.managed_company_id if target else None
    old_extras = {ep.permission for ep in target.extra_permissions} if target else set()
    actor_company = get_actor_company_id(actor, db)

    if body.permissionLevel == "company_commander" and old_managed is None and body.managedCompanyId is None:
        body.managedCompanyId = actor_company  # מפקד פלוגה תמיד משויך לפלוגה
    if target and old_level == "company_commander" and body.permissionLevel != "company_commander":
        others = db.query(models.Soldier).filter(
            models.Soldier.managed_company_id == old_managed, models.Soldier.id != target.id,
            models.Soldier.permissionLevel == "company_commander", models.Soldier.isActive.is_(True)).count()
        if not others:
            raise HTTPException(status_code=409, detail="זה מפקד הפלוגה היחיד. מנה קודם מפקד אחר")
        body.managedCompanyId = None
    if body.permissionLevel not in VALID_LEVELS:
        perms.forbid("רמת הרשאה לא תקינה")
    if not set(body.extraPermissions) <= VALID_EXTRAS:
        perms.forbid("הרשאה לא תקינה")

    # מחלקה — רק מחלקה בפלוגה של ה-actor; מפקד מחלקה — רק המחלקה שלו
    if body.sectionId != old_section:
        if body.sectionId is not None:
            perms.require(perms.section_in_actor_company(actor, body.sectionId, db), "המחלקה לא שייכת ליחידה שלך")
        if not perms.is_company_commander(actor):
            perms.require(body.sectionId == actor.sectionId, "רק מפקד פלוגה יכול להעביר חייל בין מחלקות")

    # רמת הרשאה ופלוגה מנוהלת — רק מפקד פלוגה, ורק בתוך הפלוגה שלו
    if body.permissionLevel != old_level:
        perms.require(perms.is_company_commander(actor), "רק מפקד פלוגה יכול לשנות רמת הרשאה")
    if body.managedCompanyId != old_managed:
        perms.require(perms.is_company_commander(actor), "רק מפקד פלוגה יכול לשנות שיוך פלוגה")
        perms.require(body.managedCompanyId in (None, actor_company), "אפשר לשייך רק לפלוגה שלך")
        perms.require(body.permissionLevel != "company_commander" or body.managedCompanyId is not None, "למפקד פלוגה חייבת להיות פלוגה")

    # הרשאות נוספות — לפי כללי הענקת הרשאות
    if set(body.extraPermissions) != old_extras:
        if target is None:
            perms.require(perms.can_manage_people(actor), "אין הרשאה להעניק הרשאות")
        else:
            perms.require(perms.can_grant_permissions(actor, target), "אין הרשאה להעניק הרשאות לחייל זה")


@router.get("/public")
def get_soldiers_public(db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    """רשימה מינימלית לפאנל ההתחזות — למפתחים בלבד (דורש התחברות)."""
    user = db.query(models.User).filter(models.User.soldier_id == actor.id).first()
    perms.require(bool(user and user.is_developer), "למפתחים בלבד")
    soldiers = db.query(models.Soldier).filter(models.Soldier.isActive == True).all()
    return [
        {"id": s.id, "firstName": s.firstName, "lastName": s.lastName,
         "rank": s.rank, "role": s.role, "permissionLevel": s.permissionLevel}
        for s in soldiers
    ]


@router.get("", response_model=List[schemas.SoldierOut])
def get_soldiers(db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    visible = get_visible_soldier_ids(actor, db)
    q = db.query(models.Soldier).filter(models.Soldier.id.in_(visible)).options(
        selectinload(models.Soldier.extra_permissions),
        selectinload(models.Soldier.section).selectinload(models.Section.company))
    return [soldier_to_out(s, actor) for s in q.all()]


@router.post("", response_model=schemas.SoldierOut)
def add_soldier(body: schemas.SoldierCreate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    perms.require(perms.is_company_commander(actor) or perms.is_section_commander(actor), "אין הרשאה להוסיף חיילים")
    if perms.is_section_commander(actor):
        body.sectionId = actor.sectionId  # מפקד מחלקה מוסיף רק למחלקה שלו
    _check_assignment_fields(actor, body, db, None)
    perms.require(get_actor_company_id(actor, db) is not None, "לא משויך לפלוגה")
    _normalize_and_check(body, db)
    soldier = models.Soldier(
        id=str(uuid.uuid4()),
        firstName=body.firstName, lastName=body.lastName,
        phone=body.phone, role=body.role, rank=body.rank,
        isActive=body.isActive, sectionId=body.sectionId,
        personalNumber=body.personalNumber, idNumber=body.idNumber,
        address=body.address, birthDate=body.birthDate,
        permissionLevel=body.permissionLevel, email=body.email,
        managed_company_id=body.managedCompanyId,
        company_id=_soldier_company_id(body.sectionId, actor, db),
    )
    db.add(soldier)
    db.flush()
    for perm in set(body.extraPermissions):
        db.add(models.SoldierExtraPermission(id=str(uuid.uuid4()), soldier_id=soldier.id, permission=perm))
    db.commit()
    db.refresh(soldier)
    return soldier_to_out(soldier, actor)


# שדות שחייל רשאי לעדכן בעצמו (דף הפרופיל)
SELF_EDITABLE = ["firstName", "lastName", "phone", "address", "birthDate", "email",
                 "personalNumber", "idNumber", "rank", "role"]


@router.put("/{soldier_id}", response_model=schemas.SoldierOut)
def update_soldier(soldier_id: str, body: schemas.SoldierUpdate, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    soldier = db.query(models.Soldier).filter(models.Soldier.id == soldier_id).first()
    if not soldier:
        raise HTTPException(status_code=404, detail="חייל לא נמצא")

    if perms.can_edit_soldier(actor, soldier, db):
        _check_assignment_fields(actor, body, db, soldier)
        fields = SELF_EDITABLE + ["isActive", "sectionId", "permissionLevel"]
        manage_fields = True
    elif actor.id == soldier.id:
        # עריכה עצמית: מותר לשנות פרטים אישיים, אסור לשנות הרשאות / מחלקה / סטטוס
        locked_changed = (
            body.sectionId != soldier.sectionId
            or body.permissionLevel != soldier.permissionLevel
            or body.managedCompanyId != soldier.managed_company_id
            or body.isActive != soldier.isActive
            or set(body.extraPermissions) != {ep.permission for ep in soldier.extra_permissions}
        )
        perms.require(not locked_changed, "אי אפשר לשנות לעצמך הרשאות, מחלקה או סטטוס")
        # מספר מזהה הוא שם המשתמש: חייל יכול להשלים מספר חסר, לא להחליף קיים
        for field in ("personalNumber", "idNumber"):
            old = getattr(soldier, field)
            perms.require(not old or (getattr(body, field) or "").strip() == old, "שינוי מספר מזהה נעשה על ידי המפקד")
        fields = SELF_EDITABLE
        manage_fields = False
    else:
        perms.forbid("אין הרשאה לערוך חייל זה")

    _normalize_and_check(body, db, soldier_id)
    deactivated = manage_fields and soldier.isActive and not body.isActive
    for field in fields:
        setattr(soldier, field, getattr(body, field))
    if manage_fields:
        soldier.managed_company_id = body.managedCompanyId
        soldier.company_id = _soldier_company_id(body.sectionId, actor, db, fallback=soldier.company_id)
        # עדכון הרשאות נוספות — מחיקה ויצירה מחדש
        for ep in soldier.extra_permissions:
            db.delete(ep)
        db.flush()
        for perm in set(body.extraPermissions):
            db.add(models.SoldierExtraPermission(id=str(uuid.uuid4()), soldier_id=soldier.id, permission=perm))
    user = db.query(models.User).filter(models.User.soldier_id == soldier.id).first()
    if deactivated and user:
        user.token_version += 1  # השבתה מנתקת את כל המכשירים; החזרה לפעיל דורשת כניסה מחדש
    if manage_fields and actor.id != soldier.id:
        audit.record(db, actor, "soldier.update", soldier.id, permissionLevel=body.permissionLevel,
                     extraPermissions=sorted(body.extraPermissions), isActive=body.isActive)
    # המייל של החשבון פותח כניסה עם Google, ולכן רק בעל החשבון משנה אותו
    if user and actor.id == soldier.id and not actor.impersonator and body.email and user.email != body.email:
        # מייל של חשבון אחר שלא מקושר לאף חייל (ניסיון Google ישן) — משחררים אותו
        other = db.query(models.User).filter(models.User.email == body.email, models.User.id != user.id).first()
        if other and other.soldier_id is None:
            db.delete(other)
            db.flush()
            other = None
        if other is None:
            user.email = body.email
    db.commit()
    db.refresh(soldier)
    return soldier_to_out(soldier, actor)


@router.delete("/{soldier_id}")
def delete_soldier(soldier_id: str, db: Session = Depends(get_db), actor: models.Soldier = Depends(get_current_soldier)):
    soldier = db.query(models.Soldier).filter(models.Soldier.id == soldier_id).first()
    if not soldier:
        raise HTTPException(status_code=404, detail="חייל לא נמצא")
    perms.require(perms.can_delete_soldier(actor, soldier, db), "אין הרשאה למחוק חייל זה")
    user = db.query(models.User).filter(models.User.soldier_id == soldier_id).first()
    if user:
        user.soldier_id = None
    # הסרת החייל מכל השיבוצים (אחרת המחיקה נכשלת על מפתח זר)
    db.query(models.AssignmentSoldier).filter(models.AssignmentSoldier.soldier_id == soldier_id).delete(synchronize_session=False)
    db.query(models.HourSlotSoldier).filter(models.HourSlotSoldier.soldier_id == soldier_id).delete(synchronize_session=False)
    audit.record(db, actor, "soldier.delete", soldier_id, name=f"{soldier.firstName} {soldier.lastName}")
    db.delete(soldier)
    db.commit()
    return {"ok": True}
