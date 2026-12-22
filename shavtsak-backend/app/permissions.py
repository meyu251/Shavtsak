"""
permissions.py — בדיקות הרשאה בצד השרת.

הכללים תואמים ל-shavtsak-app/lib/permissions.ts. הפרונטאנד רק מסתיר כפתורים;
ההחלטה האמיתית מתקבלת כאן, כי כל אחד יכול לשלוח בקשה ישירות לשרת.
"""

from fastapi import HTTPException
from sqlalchemy.orm import Session
from app import models
from app.isolation import get_actor_company_id

COMPANY_COMMANDER = "company_commander"
SECTION_COMMANDER = "section_commander"


def forbid(detail: str = "אין הרשאה"):
    raise HTTPException(status_code=403, detail=detail)


def extras(actor: models.Soldier) -> set[str]:
    return {ep.permission for ep in actor.extra_permissions}


def is_company_commander(actor: models.Soldier) -> bool:
    return actor.permissionLevel == COMPANY_COMMANDER


def is_section_commander(actor: models.Soldier) -> bool:
    return actor.permissionLevel == SECTION_COMMANDER


def leads_independent_section(actor: models.Soldier) -> bool:
    """מפקד מחלקה עצמאית (מחלקה בפלוגה אוטומטית) — הוא גם "מפקד הפלוגה" של עצמו."""
    return (
        is_section_commander(actor)
        and actor.section is not None
        and actor.section.company is not None
        and actor.section.company.is_auto
    )


def can_manage_tasks(actor: models.Soldier) -> bool:
    return is_company_commander(actor) or "tasks" in extras(actor) or leads_independent_section(actor)


def can_schedule(actor: models.Soldier) -> bool:
    return is_company_commander(actor) or is_section_commander(actor) or "schedule" in extras(actor)


def can_manage_people(actor: models.Soldier) -> bool:
    """ניהול כוח אדם וספר טלפונים (אנשי קשר נוספים)."""
    return is_company_commander(actor) or is_section_commander(actor) or "management" in extras(actor)


def require(condition: bool, detail: str = "אין הרשאה"):
    if not condition:
        forbid(detail)


def same_section(actor: models.Soldier, target: models.Soldier) -> bool:
    return actor.sectionId is not None and actor.sectionId == target.sectionId


LEVEL_RANK = {"soldier": 0, SECTION_COMMANDER: 1, COMPANY_COMMANDER: 2}


def outranks(actor: models.Soldier, target: models.Soldier) -> bool:
    """מפקד פלוגה מעל כולם (כולל מפקד פלוגה עמית). כל השאר — רק מעל מי שרמתו נמוכה ממש."""
    if is_company_commander(actor):
        return True
    actor_rank = LEVEL_RANK.get(actor.permissionLevel, 0)
    target_rank = LEVEL_RANK.get(target.permissionLevel, 0)
    if "management" in extras(actor) and actor_rank == 0:
        return target_rank == 0  # כל חיילי המחלקה, גם בעלי הרשאת ניהול; לא מפקד המחלקה (החלטה 4)
    return actor_rank > target_rank


def in_company(actor: models.Soldier, target: models.Soldier, db: Session) -> bool:
    company_id = get_actor_company_id(actor, db)
    return company_id is not None and get_actor_company_id(target, db) == company_id


def can_edit_soldier(actor: models.Soldier, target: models.Soldier, db: Session) -> bool:
    """עריכת פרטי חייל אחר. הרשאת ניהול ומפקד מחלקה: רק במחלקה שלהם ורק מי שמתחתיהם."""
    if not in_company(actor, target, db):
        return False
    if is_company_commander(actor):
        return True
    if is_section_commander(actor) or "management" in extras(actor):
        return same_section(actor, target) and (actor.id == target.id or outranks(actor, target))
    return False


def can_see_full_details(actor: models.Soldier, target: models.Soldier) -> bool:
    """מקביל ל-canSeeFullDetails. ההנחה: שניהם כבר באותה פלוגה (הרשימה מסוננת ב-isolation)."""
    if actor.id == target.id or is_company_commander(actor):
        return True
    if "extended_data" in extras(actor):
        return True
    if not same_section(actor, target):
        return False
    return is_section_commander(actor) or ("management" in extras(actor) and outranks(actor, target))


def can_delete_soldier(actor: models.Soldier, target: models.Soldier, db: Session) -> bool:
    if actor.id == target.id or not in_company(actor, target, db):
        return False
    if is_company_commander(actor):
        return True
    return is_section_commander(actor) and same_section(actor, target) and outranks(actor, target)


def can_grant_permissions(actor: models.Soldier, target: models.Soldier) -> bool:
    if actor.id == target.id:
        return False
    if is_company_commander(actor):
        return True
    if is_section_commander(actor) or "management" in extras(actor):
        return same_section(actor, target) and outranks(actor, target)
    return False


def section_in_actor_company(actor: models.Soldier, section_id: str, db: Session) -> bool:
    company_id = get_actor_company_id(actor, db)
    section = db.query(models.Section).filter(models.Section.id == section_id).first()
    return section is not None and company_id is not None and section.company_id == company_id
