"""
models.py — הגדרת הטבלאות בבסיס הנתונים.
כל class כאן = טבלה אחת ב-SQLite.
מבוסס על types.ts מהפרונטאנד.
"""

import uuid
from sqlalchemy import Column, String, Boolean, Integer, ForeignKey, Text, DateTime, Index, UniqueConstraint, func
from sqlalchemy.orm import relationship
from app.database import Base


def new_id():
    return str(uuid.uuid4())


def new_join_code():
    """קוד הצטרפות קצר לפלוגה — בלי תווים שקל להתבלבל ביניהם (0/O, 1/I)."""
    import secrets
    alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(8))


# ── Companies (פלוגות) ────────────────────────────────────────────────────────

class Company(Base):
    __tablename__ = "companies"

    id = Column(String, primary_key=True, default=new_id)
    name = Column(String, nullable=False)
    battalion_id = Column(String, nullable=True)  # ללא FK — לשימוש עתידי עם טבלת גדודים
    # פלוגה "אוטומטית" — נוצרת כדי לעטוף מחלקה בודדת שאין לה פלוגה אמיתית.
    # כל מחלקה מקבלת עוטפת משלה (אף פעם לא משותפת). כשהמחלקה משויכת לפלוגה
    # אמיתית, הנתונים עוברים אליה והעוטפת נמחקת (ראה isolation.move_section_to_company).
    is_auto = Column(Boolean, default=False, nullable=False)
    # קוד שמפקד הפלוגה מעביר למפקד מחלקה עצמאית כדי שיצטרף לפלוגה
    join_code = Column(String, nullable=True, unique=True, default=new_join_code)
    # קוד שהמפקד שולח לכל החיילים — נדרש בהרשמה כדי לחבר חשבון לחייל שהמפקד כבר רשם
    signup_code = Column(String, nullable=True, unique=True, default=new_join_code)

    sections = relationship("Section", back_populates="company")


# ── Sections (מחלקות) ─────────────────────────────────────────────────────────

class Section(Base):
    __tablename__ = "sections"

    id = Column(String, primary_key=True, default=new_id)
    name = Column(String, nullable=False)
    company_id = Column(String, ForeignKey("companies.id"), nullable=True)

    soldiers = relationship("Soldier", back_populates="section")
    company = relationship("Company", back_populates="sections")


# ── Soldiers (חיילים) ─────────────────────────────────────────────────────────

class Soldier(Base):
    __tablename__ = "soldiers"
    __table_args__ = (UniqueConstraint("personalNumber", name="uq_soldiers_personal_number"),
                      UniqueConstraint("idNumber", name="uq_soldiers_id_number"))

    id = Column(String, primary_key=True, default=new_id)
    firstName = Column(String, nullable=False)
    lastName = Column(String, nullable=False)
    phone = Column(String, default="")
    role = Column(String, default="")
    rank = Column(String, nullable=False)
    isActive = Column(Boolean, default=True)
    sectionId = Column(String, ForeignKey("sections.id"), nullable=True)

    # פרטים אישיים
    personalNumber = Column(String, nullable=True)
    idNumber = Column(String, nullable=True)
    address = Column(String, nullable=True)
    birthDate = Column(String, nullable=True)  # "YYYY-MM-DD"

    # הרשאות
    permissionLevel = Column(String, default="soldier")  # soldier / section_commander / company_commander
    email = Column(String, nullable=True, unique=True)   # deprecated — ראה טבלת users
    managed_company_id = Column(String, ForeignKey("companies.id"), nullable=True)
    # ^ מגדיר את תחום ה-scope של מפקד פלוגה (כאשר אין לו sectionId)
    company_id = Column(String, ForeignKey("companies.id"), nullable=True)
    # ^ הפלוגה שהחייל שייך אליה. למי שיש מחלקה — תמיד זהה לפלוגה של המחלקה.
    #   מאפשר לחייל "ללא שיוך" למחלקה להישאר בתוך הפלוגה שלו.

    section = relationship("Section", back_populates="soldiers")
    extra_permissions = relationship("SoldierExtraPermission", back_populates="soldier", cascade="all, delete-orphan")


# ── Users (משתמשים) ───────────────────────────────────────────────────────────

class User(Base):
    """
    משתמש שמחובר לאפליקציה.
    נפרד מ-Soldier — חייל יכול להיות ברשימה בלי להיות משתמש.
    Claiming: קישור User ל-Soldier דרך personalNumber/idNumber.
    """
    __tablename__ = "users"

    id = Column(String, primary_key=True, default=new_id)
    email = Column(String, nullable=True, unique=True)
    google_sub = Column(String, nullable=True, unique=True)  # Google user ID ("id" מ-userinfo)
    soldier_id = Column(String, ForeignKey("soldiers.id"), nullable=True, unique=True)
    is_developer = Column(Boolean, default=False, nullable=False)
    password_hash = Column(String, nullable=True)  # bcrypt hash; None = not set yet
    token_version = Column(Integer, nullable=False, default=0, server_default="0")  # העלאה מבטלת את כל הכניסות הקיימות

    soldier = relationship("Soldier")


class ResetCode(Base):
    """One-time password reset code issued by a commander."""
    __tablename__ = "reset_codes"

    id = Column(String, primary_key=True, default=new_id)
    user_id = Column(String, ForeignKey("users.id"), nullable=False)
    code_hash = Column(String, nullable=False)  # bcrypt hash of the 6-digit code
    expires_at = Column(DateTime, nullable=False)
    used = Column(Boolean, default=False, nullable=False)
    attempts = Column(Integer, nullable=False, default=0, server_default="0")

    user = relationship("User")


class AuditLog(Base):
    """פעולות רגישות. בלי מפתחות זרים, כדי שהרישום ישרוד מחיקה של החייל."""
    __tablename__ = "audit_log"

    id = Column(String, primary_key=True, default=new_id)
    at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())
    actor_soldier_id = Column(String, nullable=True)
    impersonator_user_id = Column(String, nullable=True)
    action = Column(String, nullable=False)
    target_id = Column(String, nullable=True)
    detail = Column(Text, nullable=True)


class SoldierExtraPermission(Base):
    """הרשאות נוספות לחייל — כל שורה = הרשאה אחת (extended_data / management / schedule / tasks)"""
    __tablename__ = "soldier_extra_permissions"
    __table_args__ = (UniqueConstraint("soldier_id", "permission", name="uq_soldier_permission"),)

    id = Column(String, primary_key=True, default=new_id)
    soldier_id = Column(String, ForeignKey("soldiers.id"), nullable=False)
    permission = Column(String, nullable=False)

    soldier = relationship("Soldier", back_populates="extra_permissions")


# ── Task Templates (תבניות משימות) ───────────────────────────────────────────

class TaskTemplate(Base):
    __tablename__ = "task_templates"

    id = Column(String, primary_key=True, default=new_id)
    name = Column(String, nullable=False)
    startTime = Column(String, nullable=False)   # "07:00"
    endTime = Column(String, nullable=False)     # "15:00"
    requiredCount = Column(Integer, default=1)
    location = Column(String, default="")
    notes = Column(Text, default="")
    hourly = Column(Boolean, default=False)
    company_id = Column(String, ForeignKey("companies.id"), nullable=True)
    archived_at = Column(DateTime(timezone=True), nullable=True)  # משימה שיש לה שיבוצים לא נמחקת אלא עוברת לארכיון

    assignments = relationship("Assignment", back_populates="task")


# ── Assignments (שיבוצים) ────────────────────────────────────────────────────

class Assignment(Base):
    __tablename__ = "assignments"
    __table_args__ = (UniqueConstraint("date", "taskId", name="uq_assignment_date_task"),)

    id = Column(String, primary_key=True, default=new_id)
    date = Column(String, nullable=False)   # "2026-04-15"
    taskId = Column(String, ForeignKey("task_templates.id"), nullable=False)

    version = Column(Integer, nullable=False, default=1, server_default="1")  # עולה בכל שמירה; מונע דריסה
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now(), onupdate=func.now())
    updated_by = Column(String, nullable=True)  # מזהה חייל, בלי מפתח זר

    task = relationship("TaskTemplate", back_populates="assignments")
    soldiers = relationship("AssignmentSoldier", back_populates="assignment", cascade="all, delete-orphan")
    hour_slots = relationship("HourSlot", back_populates="assignment", cascade="all, delete-orphan")


class AssignmentSoldier(Base):
    """חיילים משובצים למשימה — כל שורה = חייל אחד בשיבוץ"""
    __tablename__ = "assignment_soldiers"
    __table_args__ = (UniqueConstraint("assignment_id", "soldier_id", name="uq_assignment_soldier"),)

    id = Column(String, primary_key=True, default=new_id)
    assignment_id = Column(String, ForeignKey("assignments.id"), nullable=False)
    soldier_id = Column(String, ForeignKey("soldiers.id"), nullable=False)

    assignment = relationship("Assignment", back_populates="soldiers")


class HourSlot(Base):
    """פירוט שעתי — שעה ספציפית בתוך שיבוץ"""
    __tablename__ = "hour_slots"
    __table_args__ = (UniqueConstraint("assignment_id", "hour", name="uq_hour_slot"),)

    id = Column(String, primary_key=True, default=new_id)
    assignment_id = Column(String, ForeignKey("assignments.id"), nullable=False)
    hour = Column(String, nullable=False)  # "10:00"

    assignment = relationship("Assignment", back_populates="hour_slots")
    soldiers = relationship("HourSlotSoldier", back_populates="hour_slot", cascade="all, delete-orphan")


class HourSlotSoldier(Base):
    """חיילים בשעה ספציפית"""
    __tablename__ = "hour_slot_soldiers"
    __table_args__ = (UniqueConstraint("hour_slot_id", "soldier_id", name="uq_hour_slot_soldier"),)

    id = Column(String, primary_key=True, default=new_id)
    hour_slot_id = Column(String, ForeignKey("hour_slots.id"), nullable=False)
    soldier_id = Column(String, ForeignKey("soldiers.id"), nullable=False)

    hour_slot = relationship("HourSlot", back_populates="soldiers")


# ── Extra Contacts (אנשי קשר נוספים) ────────────────────────────────────────

class ExtraContact(Base):
    __tablename__ = "extra_contacts"

    id = Column(String, primary_key=True, default=new_id)
    name = Column(String, nullable=False)
    phone = Column(String, default="")
    notes = Column(Text, default="")
    company_id = Column(String, ForeignKey("companies.id"), nullable=True)


# ── Indexes ───────────────────────────────────────────────────────────────────

Index("ix_assignment_date", Assignment.date)
Index("ix_soldier_email", Soldier.email)
Index("ix_audit_at", AuditLog.at)
Index("ix_assignment_soldier_assignment", AssignmentSoldier.assignment_id)
Index("ix_assignment_soldier_soldier", AssignmentSoldier.soldier_id)
Index("ix_hour_slot_soldier_soldier", HourSlotSoldier.soldier_id)
Index("ix_hour_slot_assignment", HourSlot.assignment_id)
Index("ix_hour_slot_soldier_slot", HourSlotSoldier.hour_slot_id)
# Hierarchy + isolation indexes
Index("ix_section_company", Section.company_id)
Index("ix_soldier_managed_company", Soldier.managed_company_id)
Index("ix_user_soldier", User.soldier_id)
Index("ix_user_google_sub", User.google_sub)
