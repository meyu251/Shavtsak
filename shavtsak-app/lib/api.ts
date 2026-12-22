/**
 * api.ts — כל הקריאות לבקאנד במקום אחד.
 * כל פונקציה מחזירה Promise — חייבים await בשימוש.
 */

import { Soldier, Section, Company, TaskTemplate, Assignment, ExtraContact, HourSlot, DayContext, ShiftWarning, CopyResult } from "./types";

function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) return process.env.NEXT_PUBLIC_API_URL;
  return "/api";
}

function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem("shavtsak_token");
}

/** שגיאה מהשרת. message = הטקסט להצגה; ב-409 של שיבוץ, current = הגרסה העדכנית */
export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public current?: Assignment | null) {
    super(message);
  }
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${getApiBase()}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError("אין חיבור לשרת. בדקו את הרשת ונסו שוב.", 0);
  }
  if (res.status === 401 && token && typeof window !== "undefined" && (!path.startsWith("/auth/") || path === "/auth/me")) {
    // התחברות שפג תוקפה (או מ-DB אחר) — מנקים ושולחים למסך הכניסה במקום להציג דף שבור
    localStorage.removeItem("shavtsak_token");
    ["shavtsak_current_user", "shavtsak_original_token", "shavtsak_original_user"].forEach(k => localStorage.removeItem(k));
    window.location.href = "/login";
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const { detail, code, current } = err as { detail?: unknown; code?: string; current?: Assignment | null };
    // 422 של FastAPI מחזיר רשימה, לא טקסט
    throw new ApiError(typeof detail === "string" ? detail : res.status === 422 ? "אחד הערכים לא תקין" : `הפעולה לא הצליחה (שגיאה ${res.status}). נסו שוב.`,
      res.status, code, current);
  }
  return res.json() as Promise<T>;
}

// ── Auth ──────────────────────────────────────────────────────────────────────

export type PublicSoldier = Pick<Soldier, "id" | "firstName" | "lastName" | "rank" | "role" | "permissionLevel">;

/** מחזיר את החייל המחובר לפי ה-JWT הנוכחי — לשימוש אחרי כניסה עם Google */
export async function getMe(): Promise<Soldier & { hasPassword: boolean; isDeveloper: boolean }> {
  return req("GET", "/auth/me");
}

/** כתובת הכניסה עם Google — מפנה לבקאנד שמפנה לגוגל */
export function getGoogleLoginUrl(): string {
  return `${getApiBase()}/auth/google`;
}

/** התחזות לחייל אחר — זמין רק למשתמש עם isDeveloper=true */
export async function impersonate(soldierId: string): Promise<{ access_token: string; soldier: Soldier }> {
  return req("POST", `/auth/impersonate/${soldierId}`);
}

/** כניסה עם מספר אישי / ת"ז + סיסמא */
export async function passwordLogin(identifier: string, password: string): Promise<{ access_token: string; soldier: Soldier }> {
  return req("POST", "/auth/password/login", { identifier, password });
}

/** רישום ראשוני — מציאת חייל לפי מספר אישי/ת"ז והגדרת סיסמא */
export async function register(identifier: string, password: string, code: string): Promise<{ access_token: string; soldier: Soldier }> {
  return req("POST", "/auth/register", { identifier, password, code });
}

/** הגדרת סיסמא למשתמש המחובר */
export async function setPassword(password: string, currentPassword?: string): Promise<{ access_token?: string }> {
  return req("POST", "/auth/password/set", { password, currentPassword });
}

/** מפקד מייצר קוד איפוס לחייל */
export async function createResetCode(soldierId: string): Promise<{ code: string }> {
  return req("POST", "/auth/reset-code/create", { soldierId });
}

/** שימוש בקוד איפוס להגדרת סיסמא חדשה */
export async function useResetCode(
  identifier: string,
  code: string,
  newPassword: string,
): Promise<{ access_token: string; soldier: Soldier }> {
  return req("POST", "/auth/reset-code/use", { identifier, code, newPassword });
}

/** קישור משתמש Google לחייל קיים לפי מספר אישי/ת"ז */
export async function claimSoldier(
  userId: string,
  personalNumber?: string,
  idNumber?: string,
  password?: string,
  code?: string,
): Promise<{ access_token: string; soldier: Soldier }> {
  return req("POST", "/auth/claim", { userId, personalNumber, idNumber, password, code });
}

/** רשימה מינימלית ללא אימות — לדף הכניסה בלבד */
export async function getPublicSoldiers(): Promise<PublicSoldier[]> {
  return req("GET", "/soldiers/public");
}

// ── Soldiers ──────────────────────────────────────────────────────────────────

export async function getSoldiers(): Promise<Soldier[]> {
  return req("GET", "/soldiers");
}

export async function addSoldier(data: Omit<Soldier, "id">): Promise<Soldier> {
  return req("POST", "/soldiers", data);
}

export async function updateSoldier(id: string, data: Omit<Soldier, "id">): Promise<Soldier> {
  return req("PUT", `/soldiers/${id}`, data);
}

export async function deleteSoldier(id: string): Promise<void> {
  return req("DELETE", `/soldiers/${id}`);
}

// ── Sections ──────────────────────────────────────────────────────────────────

export async function getSections(): Promise<Section[]> {
  return req("GET", "/sections");
}

export async function addSection(data: { name: string; companyId?: string | null }): Promise<Section> {
  return req("POST", "/sections", { name: data.name, company_id: data.companyId ?? null });
}

export async function updateSection(id: string, data: { name: string; companyId?: string | null }): Promise<Section> {
  return req("PUT", `/sections/${id}`, { name: data.name, company_id: data.companyId ?? null });
}

/** מחלקה עצמאית מצטרפת לפלוגה עם קוד ההצטרפות של הפלוגה */
export async function joinCompany(sectionId: string, code: string): Promise<Section> {
  return req("POST", `/sections/${sectionId}/join`, { code });
}

export async function deleteSection(id: string): Promise<void> {
  return req("DELETE", `/sections/${id}`);
}

// ── Companies ─────────────────────────────────────────────────────────────────

export type UnitCodes = { signupCode: string | null; joinCode: string | null };

/** קוד החיילים וקוד הצטרפות המחלקות — רק מה שהמשתמש רשאי לראות */
export async function getMyCodes(): Promise<UnitCodes> {
  return req("GET", "/companies/my-codes");
}

export async function rotateCode(kind: "signup" | "join"): Promise<UnitCodes> {
  return req("POST", "/companies/my-codes/rotate", { kind });
}

export async function getCompanies(): Promise<Company[]> {
  return req("GET", "/companies");
}

export async function addCompany(data: { name: string; battalionId?: string | null }): Promise<Company> {
  return req("POST", "/companies", { name: data.name, battalion_id: data.battalionId ?? null });
}

export async function updateCompany(id: string, data: { name: string; battalionId?: string | null }): Promise<Company> {
  return req("PUT", `/companies/${id}`, { name: data.name, battalion_id: data.battalionId ?? null });
}

export async function deleteCompany(id: string): Promise<void> {
  return req("DELETE", `/companies/${id}`);
}

// ── Tasks ─────────────────────────────────────────────────────────────────────

/** includeArchived — למסכים שמציגים שיבוצים, כדי שלשיבוץ ישן יהיה שם משימה */
export async function getTasks(includeArchived = false): Promise<TaskTemplate[]> {
  return req("GET", includeArchived ? "/tasks?includeArchived=true" : "/tasks");
}

export async function addTask(data: Omit<TaskTemplate, "id">): Promise<TaskTemplate> {
  return req("POST", "/tasks", data);
}

export async function updateTask(id: string, data: Omit<TaskTemplate, "id">): Promise<TaskTemplate> {
  return req("PUT", `/tasks/${id}`, data);
}

export async function deleteTask(id: string): Promise<{ archived: boolean; keptAssignments: number }> {
  return req("DELETE", `/tasks/${id}`);
}

// ── Assignments ───────────────────────────────────────────────────────────────

export async function getAssignments(from: string, to: string): Promise<Assignment[]> {
  return req("GET", `/assignments?from=${from}&to=${to}`);
}

/** יום שלם למסך השיבוץ: שיבוצים, אזהרות ועומס 7 ימים. למשבצים בלבד. */
export async function getDayContext(date: string): Promise<DayContext> {
  return req("GET", `/schedule/context?date=${date}`);
}

/** אזהרות לטיוטה לפני שמירה — לא שומר */
export async function checkAssignment(data: { date: string; taskId: string; soldierIds: string[]; slots: HourSlot[] }): Promise<ShiftWarning[]> {
  return req("POST", "/schedule/check", data);
}

/**
 * העתקת יום. dryRun: תצוגה מקדימה בלי שמירה. skipShortRest: לא להעתיק חייל למשימה
 * שיוצרת לו חפיפה או מנוחה קצרה. שמירה עם אותן אפשרויות מחזירה את אותו planned.
 */
export async function copyDay(
  fromDate: string,
  toDate: string,
  options: { dryRun?: boolean; skipShortRest?: boolean } = {},
): Promise<CopyResult> {
  return req("POST", "/schedule/copy", { fromDate, toDate, ...options });
}

export async function createAssignment(data: {
  date: string;
  taskId: string;
  soldierIds: string[];
  slots: HourSlot[];
}): Promise<Assignment> {
  return req("POST", "/assignments", data);
}

export async function updateAssignment(id: string, data: {
  soldierIds: string[];
  slots: HourSlot[];
  version: number;
}): Promise<Assignment> {
  return req("PUT", `/assignments/${id}`, data);
}

export async function deleteAssignment(id: string, version: number): Promise<void> {
  return req("DELETE", `/assignments/${id}?version=${version}`);
}

// ── Contacts ──────────────────────────────────────────────────────────────────

export async function getContacts(): Promise<ExtraContact[]> {
  return req("GET", "/contacts");
}

export async function addContact(data: Omit<ExtraContact, "id">): Promise<ExtraContact> {
  return req("POST", "/contacts", data);
}

export async function deleteContact(id: string): Promise<void> {
  return req("DELETE", `/contacts/${id}`);
}


/** יצירת מסגרת חדשה + מפקד ראשון — לא מצריך חייל קיים מראש */
export async function bootstrapUnit(data: {
  firstName: string;
  lastName: string;
  rank: string;
  personalNumber?: string;
  idNumber?: string;
  phone: string;
  password: string;
  unitName: string;
  unitType: "section" | "company";
  joinCode?: string;
  googleUserId?: string;
}): Promise<{ access_token: string; soldier: Soldier }> {
  return req("POST", "/auth/bootstrap", data);
}
