"""
isolation.py — בידוד נתונים לפי רמת הרשאה.
מחזיר את רשימות ה-ID שמשתמש מורשה לראות.
"""

from sqlalchemy.orm import Session
from app import models
import uuid


def company_soldier_ids(company_id: str, db: Session) -> list[str]:
    """כל החיילים ששייכים לפלוגה: לפי שיוך ישיר, לפי מחלקה בפלוגה, או כמפקדי הפלוגה."""
    section_ids = [r[0] for r in db.query(models.Section.id).filter(models.Section.company_id == company_id).all()]
    cond = (models.Soldier.company_id == company_id) | (models.Soldier.managed_company_id == company_id)
    if section_ids:
        cond = cond | models.Soldier.sectionId.in_(section_ids)
    return [r[0] for r in db.query(models.Soldier.id).filter(cond).all()]


def get_visible_soldier_ids(actor: models.Soldier, db: Session) -> list[str]:
    """
    מחזיר את ה-IDs של החיילים שה-actor רשאי לראות.
    """
    level = actor.permissionLevel

    if level == "company_commander":
        if actor.managed_company_id is None:
            return [actor.id]  # בלי פלוגה — רק את עצמו, לעולם לא "הכל"
        return list(set(company_soldier_ids(actor.managed_company_id, db)) | {actor.id})

    # חייל ומפקד מחלקה — רואים את כל הפלוגה. פרטים רגישים מוסתרים ב-soldier_to_out
    company_id = get_actor_company_id(actor, db)
    if company_id is None:
        return [actor.id]
    ids = set(company_soldier_ids(company_id, db))
    ids.add(actor.id)
    return list(ids)


def get_visible_section_ids(actor: models.Soldier, db: Session) -> list[str]:
    """
    מחזיר את ה-IDs של המחלקות שה-actor רשאי לראות.
    """
    level = actor.permissionLevel

    if level == "company_commander":
        if actor.managed_company_id is None:
            return []
        return [
            r[0] for r in db.query(models.Section.id).filter(
                models.Section.company_id == actor.managed_company_id
            ).all()
        ]

    # חייל ומפקד מחלקה — רואים את מחלקות הפלוגה
    company_id = get_actor_company_id(actor, db)
    if company_id is None:
        return [actor.sectionId] if actor.sectionId else []
    return [r[0] for r in db.query(models.Section.id).filter(models.Section.company_id == company_id).all()]


def get_actor_company_id(actor: models.Soldier, db: Session) -> str | None:
    """מחזיר את ה-company_id של ה-actor. None = לא משויך לפלוגה."""
    if actor.managed_company_id:
        return actor.managed_company_id
    if actor.sectionId:
        section = db.query(models.Section).filter(models.Section.id == actor.sectionId).first()
        if section and section.company_id:
            return section.company_id
    return actor.company_id


# ── פלוגות אוטומטיות (עוטפות מחלקה בודדת) ─────────────────────────────────────

def create_auto_company(section_name: str, db: Session) -> models.Company:
    """יוצר פלוגה אוטומטית חדשה ופרטית למחלקה אחת. לעולם לא משותפת בין מחלקות."""
    company = models.Company(id=str(uuid.uuid4()), name=section_name, is_auto=True)
    db.add(company)
    db.flush()
    return company


def move_section_to_company(section: models.Section, new_company_id: str | None, db: Session) -> None:
    """
    משייך מחלקה לפלוגה. אם new_company_id ריק — המחלקה מקבלת פלוגה אוטומטית משלה.
    אם המחלקה יוצאת מפלוגה אוטומטית — המשימות ואנשי הקשר עוברים לפלוגה החדשה,
    והפלוגה האוטומטית נמחקת כשלא נשארו בה מחלקות.
    """
    old_company = section.company
    if new_company_id is None:
        if old_company is not None and old_company.is_auto:
            return  # כבר בעוטפת משלה
        if old_company is not None:
            from app.services.schedule import drop_future  # ייבוא מקומי: השירות מייבא את הקובץ הזה
            leaving = [r[0] for r in db.query(models.Soldier.id).filter(models.Soldier.sectionId == section.id)]
            drop_future(leaving, old_company.id, db)
        section.company_id = create_auto_company(section.name, db).id
        db.query(models.Soldier).filter(models.Soldier.sectionId == section.id) \
            .update({"company_id": section.company_id}, synchronize_session=False)
        db.flush()
        return
    if old_company is not None and old_company.id == new_company_id:
        return

    section.company_id = new_company_id
    db.query(models.Soldier).filter(models.Soldier.sectionId == section.id) \
        .update({"company_id": new_company_id}, synchronize_session=False)
    db.flush()
    if old_company is not None and old_company.is_auto:
        db.query(models.TaskTemplate).filter(models.TaskTemplate.company_id == old_company.id) \
            .update({"company_id": new_company_id}, synchronize_session=False)
        db.query(models.ExtraContact).filter(models.ExtraContact.company_id == old_company.id) \
            .update({"company_id": new_company_id}, synchronize_session=False)
        remaining = db.query(models.Section).filter(models.Section.company_id == old_company.id).count()
        if remaining == 0:
            db.query(models.Soldier).filter(models.Soldier.managed_company_id == old_company.id) \
                .update({"managed_company_id": None}, synchronize_session=False)
            db.query(models.Soldier).filter(models.Soldier.company_id == old_company.id) \
                .update({"company_id": new_company_id}, synchronize_session=False)
            db.delete(old_company)
            db.flush()
