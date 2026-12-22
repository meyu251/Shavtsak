export type Rank =
  | 'טוראי'
  | 'רב טוראי (רב"ט)'
  | 'סמל'
  | 'סמל ראשון (סמ"ר)'
  | 'רב סמל (רס"ל)'
  | 'רב סמל ראשון (רס"ר)'
  | 'רב סמל מתקדם (רס"מ)'
  | 'רב סמל בכיר (רס"ב)'
  | 'רב נגד (רנ"ג)'
  | 'סגן משנה (סג"מ)'
  | 'סגן'
  | 'סרן'
  | 'רב סרן (רס"ן)'
  | 'סגן אלוף (סא"ל)';

/** רמת הרשאה בסיסית — נקבעת לפי תפקיד */
export type PermissionLevel = 'soldier' | 'section_commander' | 'company_commander';

/** הרשאות נוספות — ניתנות ידנית בתוקף עד ביטול */
export type ExtraPermission = 'extended_data' | 'management' | 'schedule' | 'tasks';

export interface Company {
  id: string;
  name: string;             // "פלוגה א'", "פלוגה ב'", ...
  battalionId?: string | null; // לשימוש עתידי — ID גדוד
  joinCode?: string | null;    // מוצג רק למפקד הפלוגה — קוד הצטרפות למחלקות עצמאיות
}

export interface Section {
  id: string;
  name: string;             // "מחלקה 1", "מחלקה 2", ...
  companyId?: string | null; // ID הפלוגה שהמחלקה שייכת אליה
}

export interface Soldier {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  role: string;
  rank: Rank;
  isActive: boolean;
  sectionId: string | null;
  // פרטים אישיים — גישה לפי הרשאה
  personalNumber?: string;  // מספר אישי
  idNumber?: string;        // תעודת זהות
  address?: string;         // כתובת
  birthDate?: string;       // תאריך לידה YYYY-MM-DD
  // הרשאות
  permissionLevel: PermissionLevel;
  extraPermissions: ExtraPermission[];
  // Google OAuth (deprecated — נמצא בטבלת users)
  email?: string;
  // היררכיה — מפקד פלוגה שמנהל פלוגה ספציפית
  managedCompanyId?: string | null;
  // המחלקה של החייל היא יחידה עצמאית (לא שייכת לפלוגה אמיתית)
  unitIsAuto?: boolean;
  // dev-only — מגיע מטבלת users, לא מאוחסן לחיילים
  isDeveloper?: boolean;
  hasPassword?: boolean;
}

export interface ExtraContact {
  id: string;
  name: string;
  phone: string;
  notes?: string;
}

export interface TaskTemplate {
  id: string;
  name: string;
  startTime: string; // "07:00"
  endTime: string;   // "15:00"
  requiredCount: number;
  location: string;
  notes: string;
  /** true = hourly mode: select hours manually; false/undefined = block mode: default all hours */
  hourly?: boolean;
  /** נמחקה אחרי שהיו לה שיבוצים: מוצגת רק בימים שבהם היא משובצת */
  archived?: boolean;
}

export interface HourSlot {
  hour: string;        // "10:00" — start of the hour
  soldierIds: string[];
}

export interface Assignment {
  id: string;
  date: string;        // "2026-04-12"
  taskId: string;
  version: number;     // נשלח חזרה בשמירה; אם השתנה בינתיים השרת מחזיר 409
  soldierIds: string[]; // all assigned soldiers (union across slots, for quick lookups)
  slots?: HourSlot[];   // per-hour breakdown; absent on legacy assignments
  warnings?: ShiftWarning[] | null; // רק בתשובה לשמירה
}

export interface Shift {
  date: string;      // יום השבצ"ק (יום ההתחלה)
  taskId: string;
  taskName: string;
  start: string;     // "2026-12-23T23:00"
  end: string;       // "2026-12-24T07:00"
}

export interface ShiftWarning {
  soldierId: string;
  type: 'overlap' | 'rest';
  restHours: number | null;
  first: Shift;
  second: Shift;
}

export interface SoldierLoad {
  soldierId: string;
  hours: number;       // סכום שעות ב-7 ימי שבצ"ק, כולל היום המוצג. בלי פיצול לילה/שבת
  shifts: Shift[];     // אתמול, היום ומחר
}

export interface DayContext {
  date: string;
  loadFrom: string;
  minRestHours: number; // אזהרת מנוחה מתחת לסף הזה
  assignments: Assignment[];
  warnings: ShiftWarning[];
  soldiers: SoldierLoad[];
}

export interface CopyResult {
  dryRun: boolean;
  /** מה מועתק (או יועתק, בתצוגה מקדימה), לפי שעת התחלה */
  planned: { taskId: string; soldierIds: string[]; slots: HourSlot[] }[];
  created: Assignment[];   // ריק בתצוגה מקדימה
  skipped: { taskId: string; reason: 'exists' | 'archived' | 'empty' }[];
  dropped: { taskId: string; soldierId: string; reason: 'inactive' | 'not_allowed' | 'rest' }[];
  warnings: ShiftWarning[];
}

export interface AppData {
  soldiers: Soldier[];
  sections: Section[];
  companies: Company[];
  taskTemplates: TaskTemplate[];
  assignments: Assignment[];
  extraContacts: ExtraContact[];
  menuOrder?: string[]; // ['all', 'none', ...section IDs] — display order of the sidebar list
}

/** המשתמש המחובר כרגע (מאוחסן ב-localStorage) */
export interface CurrentUser {
  soldierId: string;
}
