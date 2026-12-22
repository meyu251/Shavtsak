"""
schemas.py — הגדרת צורת הנתונים שנכנסים ויוצאים מה-API.
Pydantic מוודא שהנתונים תקינים לפני שמגיעים לקוד.
"""

from pydantic import BaseModel, Field, AliasChoices
from typing import Annotated, Optional, List

# bcrypt מתעלם מכל מה שאחרי 72 בתים. האורך המינימלי נבדק ב-router עם הודעה בעברית
Password = Annotated[str, Field(max_length=72, pattern=r"^[^\x00]*$")]


# ── Companies ─────────────────────────────────────────────────────────────────

class CompanyCreate(BaseModel):
    name: str
    battalion_id: Optional[str] = None

class CompanyUpdate(BaseModel):
    name: str
    battalion_id: Optional[str] = None

class CompanyOut(BaseModel):
    id: str
    name: str
    # validation_alias → קריאה מ-ORM (snake_case), פלט JSON → camelCase
    battalionId: Optional[str] = Field(None, validation_alias=AliasChoices('battalion_id', 'battalionId'))
    joinCode: Optional[str] = None  # מוצג רק למפקד הפלוגה — קוד הצטרפות למחלקות עצמאיות
    model_config = {"from_attributes": True}


# ── Sections ──────────────────────────────────────────────────────────────────

class SectionCreate(BaseModel):
    name: str
    company_id: Optional[str] = None

class SectionUpdate(BaseModel):
    name: str
    company_id: Optional[str] = None

class SectionOut(BaseModel):
    id: str
    name: str
    companyId: Optional[str] = Field(None, validation_alias=AliasChoices('company_id', 'companyId'))
    model_config = {"from_attributes": True}


# ── Soldiers ──────────────────────────────────────────────────────────────────

class SoldierCreate(BaseModel):
    firstName: str
    lastName: str
    phone: str = ""
    role: str = ""
    rank: str
    isActive: bool = True
    sectionId: Optional[str] = None
    personalNumber: Optional[str] = None
    idNumber: Optional[str] = None
    address: Optional[str] = None
    birthDate: Optional[str] = None
    permissionLevel: str = "soldier"
    extraPermissions: List[str] = []
    email: Optional[str] = None
    managedCompanyId: Optional[str] = None

class SoldierUpdate(SoldierCreate):
    pass

class SoldierOut(BaseModel):
    id: str
    firstName: str
    lastName: str
    phone: str
    role: str
    rank: str
    isActive: bool
    sectionId: Optional[str]
    personalNumber: Optional[str]
    idNumber: Optional[str]
    address: Optional[str]
    birthDate: Optional[str]
    permissionLevel: str
    extraPermissions: List[str]
    email: Optional[str]
    managedCompanyId: Optional[str] = Field(None, validation_alias=AliasChoices('managed_company_id', 'managedCompanyId'))
    unitIsAuto: bool = False  # המחלקה של החייל היא יחידה עצמאית (פלוגה אוטומטית)
    model_config = {"from_attributes": True}


# ── Task Templates ────────────────────────────────────────────────────────────

class TaskCreate(BaseModel):
    name: str
    startTime: str
    endTime: str
    requiredCount: int = 1
    location: str = ""
    notes: str = ""
    hourly: bool = False

class TaskUpdate(TaskCreate):
    pass

class TaskOut(BaseModel):
    id: str
    name: str
    startTime: str
    endTime: str
    requiredCount: int
    location: str
    notes: str
    hourly: bool
    model_config = {"from_attributes": True}


# ── Assignments ───────────────────────────────────────────────────────────────

class HourSlotIn(BaseModel):
    hour: str
    soldierIds: List[str]

class AssignmentCreate(BaseModel):
    date: str           # "2026-04-15"
    taskId: str
    soldierIds: List[str]
    slots: List[HourSlotIn] = []

class AssignmentUpdate(BaseModel):
    soldierIds: List[str]
    slots: List[HourSlotIn] = []

class HourSlotOut(BaseModel):
    hour: str
    soldierIds: List[str]

class AssignmentOut(BaseModel):
    id: str
    date: str
    taskId: str
    soldierIds: List[str]
    slots: List[HourSlotOut]
    model_config = {"from_attributes": True}


# ── Extra Contacts ────────────────────────────────────────────────────────────

class ContactCreate(BaseModel):
    name: str
    phone: str = ""
    notes: str = ""

class ContactUpdate(ContactCreate):
    pass

class ContactOut(BaseModel):
    id: str
    name: str
    phone: str
    notes: str
    model_config = {"from_attributes": True}


# ── Auth ──────────────────────────────────────────────────────────────────────

class MeOut(SoldierOut):
    isDeveloper: bool = False
    hasPassword: bool = False


class PasswordLoginRequest(BaseModel):
    identifier: str  # personalNumber or idNumber
    password: str

class ClaimRequest(BaseModel):
    userId: str
    personalNumber: Optional[str] = None
    idNumber: Optional[str] = None
    password: Optional[str] = None  # נדרש כשלחייל כבר יש חשבון עם סיסמא
    code: Optional[str] = None      # קוד החיילים של היחידה — נדרש בקישור ראשון

class SetPasswordRequest(BaseModel):
    password: Password
    currentPassword: Optional[str] = None  # חובה כשכבר יש סיסמא

class ResetCodeCreateRequest(BaseModel):
    soldierId: str  # commander specifies which soldier needs a reset

class ResetCodeUseRequest(BaseModel):
    identifier: str  # personalNumber or idNumber
    code: str
    newPassword: Password

class TokenOut(BaseModel):
    access_token: str
    token_type: str = "bearer"
    soldier: MeOut  # כולל hasPassword, כדי שהמסך לא יבקש סיסמא שוב

class ResetCodeOut(BaseModel):
    code: str  # plain 6-digit code shown once to the commander

class JoinCompanyRequest(BaseModel):
    code: str


class RegisterRequest(BaseModel):
    identifier: str  # personalNumber or idNumber
    password: Password
    code: Optional[str] = None  # קוד החיילים של היחידה


class UnitCodesOut(BaseModel):
    signupCode: Optional[str] = None  # קוד לחיילים (מפקד פלוגה ומפקדי מחלקות)
    joinCode: Optional[str] = None    # קוד הצטרפות מחלקות (רק מפקד פלוגה אמיתית)


class RotateCodeRequest(BaseModel):
    kind: str  # "signup" | "join"


class BootstrapIn(BaseModel):
    firstName: str
    lastName: str
    rank: str
    personalNumber: Optional[str] = None
    idNumber: Optional[str] = None
    phone: str = ""
    password: Password
    unitName: str
    unitType: str  # "section" | "company"
    joinCode: Optional[str] = None      # מחלקה שמצטרפת מיד לפלוגה קיימת
    googleUserId: Optional[str] = None  # מקשר משתמש Google שעוד לא שויך
