"""
schemas.py — הגדרת צורת הנתונים שנכנסים ויוצאים מה-API.
Pydantic מוודא שהנתונים תקינים לפני שמגיעים לקוד.
"""

from pydantic import AliasChoices, BaseModel, Field, StringConstraints, field_validator
from datetime import date as Date
from typing import Annotated, List, Literal, Optional

# bcrypt מתעלם מכל מה שאחרי 72 בתים. האורך המינימלי נבדק ב-router עם הודעה בעברית
NO_NUL = r"^[^\x00]*$"  # PostgreSQL לא שומר את התו הזה ומחזיר שגיאת שרת
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80, pattern=NO_NUL)]
Short = Annotated[str, Field(max_length=200, pattern=NO_NUL)]
Long = Annotated[str, Field(max_length=5000, pattern=NO_NUL)]
HHMM = Annotated[str, Field(pattern=r"^([01]\d|2[0-3]):[0-5]\d$")]
Password = Annotated[str, Field(max_length=72, pattern=NO_NUL)]


# ── Companies ─────────────────────────────────────────────────────────────────

class CompanyCreate(BaseModel):
    name: Name
    battalion_id: Optional[str] = None

class CompanyUpdate(BaseModel):
    name: Name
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
    name: Name
    company_id: Optional[str] = None

class SectionUpdate(BaseModel):
    name: Name
    company_id: Optional[str] = None

class SectionOut(BaseModel):
    id: str
    name: str
    companyId: Optional[str] = Field(None, validation_alias=AliasChoices('company_id', 'companyId'))
    model_config = {"from_attributes": True}


# ── Soldiers ──────────────────────────────────────────────────────────────────

class SoldierCreate(BaseModel):
    firstName: Name
    lastName: Name
    phone: Short = ""
    role: Short = ""
    rank: Name
    isActive: bool = True
    sectionId: Optional[str] = None
    personalNumber: Optional[Short] = None
    idNumber: Optional[Short] = None
    address: Optional[Short] = None
    birthDate: Optional[Short] = None
    permissionLevel: str = "soldier"
    extraPermissions: List[str] = []
    email: Optional[Short] = None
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
    name: Name
    startTime: HHMM
    endTime: HHMM
    requiredCount: int = Field(1, ge=1, le=500)
    location: Short = ""
    notes: Long = ""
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
    archived: bool = Field(False, validation_alias=AliasChoices("archived_at", "archived"))

    @field_validator("archived", mode="before")
    @classmethod
    def _archived(cls, v):
        return bool(v)

    model_config = {"from_attributes": True}


# ── Assignments ───────────────────────────────────────────────────────────────

class HourSlotIn(BaseModel):
    hour: HHMM
    soldierIds: List[str]

class AssignmentCreate(BaseModel):
    date: Date          # "2026-04-15"
    taskId: str
    soldierIds: List[str] = []
    slots: List[HourSlotIn] = []

class AssignmentUpdate(BaseModel):
    soldierIds: List[str]
    slots: List[HourSlotIn] = []
    version: Optional[int] = None  # הגרסה שהמסך ראה. חסר = בלי בדיקה (מסך ישן)

class HourSlotOut(BaseModel):
    hour: str
    soldierIds: List[str]

class ShiftOut(BaseModel):
    date: str    # יום השבצ"ק (יום ההתחלה)
    taskId: str
    taskName: str
    start: str   # "2026-12-23T23:00", שעון ישראל
    end: str     # "2026-12-24T07:00"

class WarningOut(BaseModel):
    soldierId: str
    type: Literal["overlap", "rest"]
    restHours: Optional[float] = None  # רק ב-rest
    first: ShiftOut
    second: ShiftOut

class AssignmentOut(BaseModel):
    id: str
    date: str
    taskId: str
    version: int
    soldierIds: List[str]
    slots: List[HourSlotOut]
    warnings: Optional[List[WarningOut]] = None  # רק בתשובה לשמירה

class LoadOut(BaseModel):
    soldierId: str
    hours: float = 0  # 7 ימי שבצ"ק עד היום המוצג, כולל
    shifts: List[ShiftOut] = []  # אתמול, היום ומחר

class DayContextOut(BaseModel):
    date: str
    loadFrom: str
    minRestHours: float  # סף אזהרת המנוחה, להצגה במסך
    assignments: List[AssignmentOut]
    warnings: List[WarningOut]
    soldiers: List[LoadOut]

class CopyIn(BaseModel):
    fromDate: Date
    toDate: Date
    dryRun: bool = False          # תצוגה מקדימה: מחשב ולא שומר
    skipShortRest: bool = False   # לא להעתיק חייל למשימה שיוצרת לו חפיפה או מנוחה קצרה

class CopySkip(BaseModel):
    taskId: str
    reason: Literal["exists", "archived", "empty"]

class CopyDrop(BaseModel):
    taskId: str
    soldierId: str
    reason: Literal["inactive", "not_allowed", "rest"]

class PlannedOut(BaseModel):
    taskId: str
    soldierIds: List[str]
    slots: List[HourSlotOut]

class CopyOut(BaseModel):
    dryRun: bool = False
    planned: List[PlannedOut] = []    # מה מועתק (או יועתק, ב-dryRun)
    created: List[AssignmentOut] = []  # ריק ב-dryRun
    skipped: List[CopySkip] = []
    dropped: List[CopyDrop] = []
    warnings: List[WarningOut] = []


# ── Extra Contacts ────────────────────────────────────────────────────────────

class ContactCreate(BaseModel):
    name: Name
    phone: Short = ""
    notes: Long = ""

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
    firstName: Short
    lastName: Short
    rank: Name
    personalNumber: Optional[str] = None
    idNumber: Optional[str] = None
    phone: str = ""
    password: Password
    unitName: str
    unitType: str  # "section" | "company"
    joinCode: Optional[str] = None      # מחלקה שמצטרפת מיד לפלוגה קיימת
    googleUserId: Optional[str] = None  # מקשר משתמש Google שעוד לא שויך
