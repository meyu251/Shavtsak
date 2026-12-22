import { Soldier, ExtraPermission, PermissionLevel } from './types';

export function fullName(s: Soldier) {
  return `${s.firstName} ${s.lastName}`;
}

/**
 * האם הצופה יכול לראות פרטים מלאים של היעד (ת"ז, מספר אישי, תאריך לידה, מייל)?
 * כתובת, טלפון, דרגה ותפקיד גלויים לכל הפלוגה; השרת שולח null בשדות שמוסתרים.
 */
export function canSeeFullDetails(viewer: Soldier, target: Soldier): boolean {
  if (viewer.id === target.id || viewer.permissionLevel === 'company_commander') return true;
  if (viewer.extraPermissions.includes('extended_data')) return true;
  if (!sameSection(viewer, target)) return false;
  return viewer.permissionLevel === 'section_commander'
    || (viewer.extraPermissions.includes('management') && outranks(viewer, target));
}

const LEVEL_RANK: Record<PermissionLevel, number> = { soldier: 0, section_commander: 1, company_commander: 2 };

function sameSection(a: Soldier, b: Soldier): boolean {
  return a.sectionId !== null && a.sectionId === b.sectionId;
}

/**
 * האם הצופה מעל היעד? מקביל ל-outranks בשרת (app/permissions.py).
 * מפקד פלוגה מעל כולם. בעל הרשאת ניהול (חייל) מעל כל חייל, גם בעל ניהול אחר, אבל לא מעל מפקד.
 */
export function outranks(viewer: Soldier, target: Soldier): boolean {
  if (viewer.permissionLevel === 'company_commander') return true;
  const viewerRank = LEVEL_RANK[viewer.permissionLevel] ?? 0;
  const targetRank = LEVEL_RANK[target.permissionLevel] ?? 0;
  if (viewer.extraPermissions.includes('management') && viewerRank === 0) return targetRank === 0;
  return viewerRank > targetRank;
}

/**
 * האם הצופה יכול לערוך פרטי חייל אחר (כולל מחלקה, סטטוס והרשאות)?
 * מפקד מחלקה ובעל הרשאת ניהול: רק במחלקה שלהם ורק מי שמתחתיהם (החלטה 4).
 */
export function canEditSoldier(viewer: Soldier, target?: Soldier): boolean {
  if (viewer.permissionLevel === 'company_commander') return true;
  if (!target) return false;
  if (viewer.permissionLevel === 'section_commander' || viewer.extraPermissions.includes('management')) {
    return sameSection(viewer, target) && (viewer.id === target.id || outranks(viewer, target));
  }
  return false;
}

/** האם הצופה יכול להוסיף חיילים? */
export function canAddSoldier(viewer: Soldier): boolean {
  return (
    viewer.permissionLevel === 'company_commander' ||
    viewer.permissionLevel === 'section_commander'
  );
}

/** האם הצופה יכול למחוק חייל? מ"מ: רק מי שמתחתיו במחלקתו. בעל הרשאת ניהול לא מוחק. */
export function canDeleteSoldier(viewer: Soldier, target?: Soldier): boolean {
  if (!target || viewer.id === target.id) return false;
  if (viewer.permissionLevel === 'company_commander') return true;
  return viewer.permissionLevel === 'section_commander' && sameSection(viewer, target) && outranks(viewer, target);
}

/** האם הצופה יכול לנהל הרשאות בכלל? */
export function canManagePermissions(viewer: Soldier): boolean {
  return (
    viewer.permissionLevel === 'company_commander' ||
    viewer.permissionLevel === 'section_commander' ||
    viewer.extraPermissions.includes('management')
  );
}

/**
 * האם הצופה יכול להעניק או לבטל הרשאה נוספת ליעד? מקביל ל-can_grant_permissions בשרת.
 * מפקד פלוגה: לכל אחד. מפקד מחלקה ובעל הרשאת ניהול: רק למי שמתחתיהם במחלקה שלהם.
 */
// הפרמטר השלישי נשאר כדי שהקוראים הקיימים לא ישתנו; הכלל זהה לכל ההרשאות
export function canGrantPermission(granter: Soldier, target: Soldier, permission?: ExtraPermission): boolean {
  void permission;
  if (granter.id === target.id) return false;
  if (granter.permissionLevel === 'company_commander') return true;
  if (granter.permissionLevel === 'section_commander' || granter.extraPermissions.includes('management')) {
    return sameSection(granter, target) && outranks(granter, target);
  }
  return false;
}

/**
 * האם הצופה יכול לשנות את רמת ההרשאה הבסיסית (permissionLevel) של יעד?
 * רק מפקד פלוגה יכול לעשות זאת.
 */
export function canChangePermissionLevel(granter: Soldier): boolean {
  return granter.permissionLevel === 'company_commander';
}

/** האם הצופה יכול לגשת לניהול כוח אדם? */
export function canAccessSoldierManagement(viewer: Soldier): boolean {
  return (
    viewer.permissionLevel === 'company_commander' ||
    viewer.permissionLevel === 'section_commander' ||
    viewer.extraPermissions.includes('management')
  );
}

/** האם הצופה יכול לגשת לשבצ"ק יומי? */
export function canAccessSchedule(viewer: Soldier): boolean {
  return (
    viewer.permissionLevel === 'company_commander' ||
    viewer.permissionLevel === 'section_commander' ||
    viewer.extraPermissions.includes('schedule')
  );
}

/** את מי מותר לשבץ? מפקד מחלקה (בלי הרשאת שיבוץ): רק את המחלקה שלו. השרת שומר על שאר החיילים. */
export function canScheduleSoldier(viewer: Soldier, target: Soldier): boolean {
  if (!canAccessSchedule(viewer)) return false;
  if (viewer.permissionLevel === 'section_commander' && !viewer.extraPermissions.includes('schedule')) {
    return viewer.sectionId !== null && viewer.sectionId === target.sectionId;
  }
  return true;
}

/** האם הצופה יכול לגשת לניהול משימות? מפקד מחלקה עצמאית מנהל את המשימות של עצמו. */
export function canAccessTaskManagement(viewer: Soldier): boolean {
  return (
    viewer.permissionLevel === 'company_commander' ||
    viewer.extraPermissions.includes('tasks') ||
    (viewer.permissionLevel === 'section_commander' && Boolean(viewer.unitIsAuto))
  );
}

/** האם הצופה יכול לנהל פלוגות (יצירה/עריכה/מחיקה)? */
export function canManageCompanies(viewer: Soldier): boolean {
  return viewer.permissionLevel === 'company_commander';
}

/** @deprecated השתמש בפונקציות הספציפיות במקום */
export function canAccessCommanderFeatures(viewer: Soldier): boolean {
  return canAccessSoldierManagement(viewer);
}

export const PERMISSION_LEVEL_LABELS: Record<PermissionLevel, string> = {
  soldier: 'חייל',
  section_commander: 'מפקד מחלקה',
  company_commander: 'מפקד פלוגה',
};

export const EXTRA_PERMISSION_LABELS: Record<ExtraPermission, string> = {
  extended_data: 'גישה מורחבת לנתונים',
  management: 'הרשאת ניהול',
  schedule: 'שיבוץ יומי',
  tasks: 'ניהול משימות',
};

export const EXTRA_PERMISSION_DESC: Record<ExtraPermission, string> = {
  extended_data: 'רואה פרטים מלאים של כולם, לא יכול לתת הרשאות לאחרים',
  management: 'גישה מורחבת + יכולת לתת ולבטל הרשאות לחיילי המחלקה',
  schedule: 'גישה לדף שבצ"ק יומי ויכולת שיבוץ',
  tasks: 'גישה לדף ניהול משימות ויכולת עריכה',
};
