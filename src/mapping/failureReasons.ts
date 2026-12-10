/**
 * Hebrew failure reasons for staff, written to the subitem column "סיבת דחייה" (text_mm903ne6) when this backend marks
 * a change "נכשל" or leaves it for manual review (switch FAILURE_REASON_WRITE). Each text says what happened and what
 * to do, and always ends with the code in brackets. The texts are fixed: never a personal value (ID, email, phone, name).
 */

const TECHNICAL_DATA = "הנתונים הטכניים של הבקשה חסרים או פגומים. יש לטפל בשינוי ידנית ולדווח לתמיכה הטכנית.";
const UNCERTAIN = "לא ברור אם השינוי נשמר ב-monday. אין לאשר שוב לפני בדיקה ידנית; יש לפנות לתמיכה הטכנית.";
const INTERNAL = "שגיאה פנימית בהחלת השינוי. יש לפנות לתמיכה הטכנית.";
const NOT_ALLOWED = "פעולה זו אינה מותרת בלוח היעד. יש לטפל בשינוי ידנית.";
const TARGET_ID_BAD = "מזהה הרשומה לעדכון בבקשה אינו תקין. יש לטפל בשינוי ידנית.";
const OWNERSHIP = "הרשומה לעדכון אינה שייכת לבוגר של הבקשה. יש לבדוק ידנית.";
const REGISTRATION_RECORD = "רשומת הבוגר שנוצרה לבקשה זו חסרה, בארכיון או שונתה. יש לבדוק ידנית.";
const FIX_BY_HAND = "אפשר לעדכן ידנית ברשומה.";

/** Exact codes. */
const TEXTS: Record<string, string> = {
  // registration
  GRADUATE_ALREADY_EXISTS: "תעודת הזהות כבר קיימת במאגר הבוגרים. יש לבדוק ידנית.",
  EMAIL_IN_USE: "כתובת המייל כבר רשומה אצל בוגר אחר. יש לבדוק ידנית.",
  GRADUATE_EMAIL_ADDED: "בזמן האישור נוסף לרשומה מייל אחר. המייל מהבקשה לא נכתב, יש לבדוק ידנית.",
  INVALID_NATIONAL_ID: "תעודת הזהות בבקשה אינה תקינה. יש לבדוק ידנית.",
  NATIONAL_ID_MISMATCH: "תעודת הזהות בבקשה אינה עקבית. יש לבדוק ידנית.",
  PARENT_NATIONAL_ID_MISSING: "חסרה תעודת זהות בבקשה. יש לבדוק ידנית.",
  PARENT_ALUMNI_ID_CONFLICT: "הבקשה כבר מקושרת לבוגר אחר. יש לבדוק ידנית.",
  REQUIRED_FIELD_MISSING: "חסר בבקשה שדה חובה (למשל שם או מייל). יש לבדוק ידנית.",
  REGISTRATION_RECORD_NOT_ACTIVE: REGISTRATION_RECORD,
  REGISTRATION_RECORD_WRONG_BOARD: REGISTRATION_RECORD,
  REGISTRATION_RECORD_MISMATCH: REGISTRATION_RECORD,
  UNMATCHED_GRADUATE: "בקשה של בוגר שלא זוהה. יש לטפל בה ידנית.",
  // refer a friend (REFERRAL_TO_ALUMNI)
  REFERRAL_DETAILS_MISSING: "יש לאשר את ההפניה מאפליקציית האישורים (חסרים ת.ז., מייל או פרטים מאושרים).",
  DECISION_CHANGED_AFTER_APPLIED: "ההחלטה שונתה אחרי הביצוע. לא בוצע שינוי נוסף.",
  NO_LONGER_REJECTED: "השינוי כבר אינו דחוי, ולכן לא בוצע.",
  // attempts used up (MAX_ATTEMPTS_REASON)
  MAX_ATTEMPTS_REACHED: "הגיע מספר הניסיונות המרבי. יש לטפל ידנית.",
  // a deferral (review 49 finding 1); not written by the executor today, kept like TARGET_BUSY so every code has a text
  REFERRAL_VALUES_CHANGED: "פרטי ההפניה שונו בזמן הביצוע. השינוי יבוצע אוטומטית בהמשך עם הפרטים החדשים.",
  // graduate and target record
  GRADUATE_NOT_FOUND: "לא נמצא בוגר פעיל עם תעודת הזהות של הבקשה. יש לבדוק את רשומת הבוגר.",
  GRADUATE_AMBIGUOUS: "נמצא יותר מבוגר אחד עם אותה תעודת זהות. יש לאחד את הרשומות ואז לאשר שוב.",
  TARGET_NOT_FOUND: "הרשומה לעדכון לא נמצאה (ייתכן שנמחקה). יש לבדוק ידנית.",
  TARGET_NOT_ACTIVE: "הרשומה לעדכון אינה פעילה (בארכיון או נמחקה). יש לבדוק ידנית.",
  TARGET_WRONG_BOARD: "הרשומה לעדכון נמצאת בלוח אחר מהצפוי. יש לבדוק ידנית.",
  TARGET_ID_MISSING: "חסר בבקשה מזהה הרשומה לעדכון. יש לטפל בשינוי ידנית.",
  TARGET_ID_MISMATCH: TARGET_ID_BAD,
  INVALID_TARGET_ID: TARGET_ID_BAD,
  OWNERSHIP_MISMATCH: OWNERSHIP,
  OWNERSHIP_AMBIGUOUS: OWNERSHIP,
  // what may be written
  COLUMN_NOT_WRITABLE: "השדה הזה אינו מתעדכן אוטומטית. " + FIX_BY_HAND,
  CREATE_NOT_ALLOWED: NOT_ALLOWED,
  UPDATE_NOT_ALLOWED: NOT_ALLOWED,
  ARCHIVE_NOT_ALLOWED: NOT_ALLOWED,
  OPT_OUT_WRONG_BOARD: NOT_ALLOWED,
  EMPTY_PAYLOAD: "אין בבקשה ערכים לשמירה. אפשר לדחות את השינוי.",
  // values
  INVALID_VALUE_EMPTY: "הערך החדש ריק ואינו מותר בשדה זה. " + FIX_BY_HAND,
  INVALID_VALUE_INVALID_PHONE: "מספר הטלפון בבקשה אינו תקין. " + FIX_BY_HAND,
  INVALID_VALUE_INVALID_EMAIL: "כתובת המייל בבקשה אינה תקינה. " + FIX_BY_HAND,
  INVALID_VALUE_UNKNOWN_LABEL: "הערך אינו קיים כאפשרות (תווית) בלוח. יש להוסיף את התווית בלוח ולאשר שוב, או לעדכן ידנית.",
  INVALID_VALUE_AMBIGUOUS_LABEL: "הערך מתאים ליותר מתווית אחת בלוח. יש לתקן את התוויות בלוח ולאשר שוב.",
  INVALID_VALUE_INVALID_DROPDOWN_VALUE: "ערך הבחירה בבקשה אינו תקין. " + FIX_BY_HAND,
  INVALID_VALUE_INVALID_NUMBER: "ערך מספרי בבקשה (למשל שנה) אינו תקין. " + FIX_BY_HAND,
  INVALID_VALUE_INVALID_DATE: "התאריך בבקשה אינו תקין. " + FIX_BY_HAND,
  INVALID_VALUE_INVALID_URL: "הקישור בבקשה אינו תקין. " + FIX_BY_HAND,
  INVALID_VALUE_INVALID_CHECKBOX: "ערך הסימון בבקשה אינו תקין. " + FIX_BY_HAND,
  INVALID_VALUE_UNKNOWN_COUNTRY: "המדינה בבקשה לא זוהתה. " + FIX_BY_HAND,
  INVALID_VALUE_UNSUPPORTED_TYPE: "סוג העמודה בלוח אינו נתמך לעדכון אוטומטי. " + FIX_BY_HAND,
  // board structure and monday
  SCHEMA_DRIFT: "מבנה הלוח ב-monday השתנה (עמודה או תווית חסרה או שונתה). יש לפנות לתמיכה הטכנית.",
  MUTATION_FAILED_NOT_APPLIED: "השינוי לא נשמר ב-monday. אפשר לאשר שוב.",
  MONDAY_SEARCH_INCOMPLETE: "monday החזיר תשובה חלקית לחיפוש, ולכן השינוי לא הוחל. יש לבדוק ידנית לפני אישור חוזר.",
  TARGET_BUSY: "שינוי אחר של אותו בוגר נמצא בביצוע. השינוי יבוצע אוטומטית בהמשך.",
  NO_LONGER_APPROVED: "השינוי כבר אינו מאושר, ולכן לא בוצע.",
  // technical data of the request
  TECHNICAL_DATA_MISSING: TECHNICAL_DATA,
  INVALID_PAYLOAD: TECHNICAL_DATA,
  INVALID_PAYLOAD_JSON: TECHNICAL_DATA,
  INVALID_TECHNICAL_ID: TECHNICAL_DATA,
  FIELD_ID_MISMATCH: TECHNICAL_DATA,
  OPERATION_MISMATCH: TECHNICAL_DATA,
  UNKNOWN_TARGET_BOARD: TECHNICAL_DATA,
  INVALID_CHANGE_ID: TECHNICAL_DATA,
  CHANGE_PARENT_ID_MISMATCH: TECHNICAL_DATA,
  WRONG_SUBITEM_BOARD: TECHNICAL_DATA,
  WRONG_PARENT_BOARD: TECHNICAL_DATA,
  PARENT_MISMATCH: TECHNICAL_DATA,
  PARENT_MISSING: TECHNICAL_DATA,
  PARENT_NOT_FOUND: TECHNICAL_DATA,
  // outcome cannot be verified (manual review)
  UNCERTAIN_OUTCOME: UNCERTAIN,
  UNEXPECTED_DURING_MUTATION: UNCERTAIN,
  INTENT_MISSING: UNCERTAIN,
  RETRY_AFTER_RECONCILE_EXHAUSTED: UNCERTAIN,
  RECONCILE_AMBIGUOUS: UNCERTAIN,
  RECONCILE_DUPLICATE_CREATE: "ייתכן שנוצרה רשומה כפולה. יש לבדוק ידנית ולמחוק את הכפילות; אין לאשר שוב.",
  RECONCILE_OWNERSHIP_CHANGED: UNCERTAIN,
  RECONCILE_TARGET_UNREADABLE: UNCERTAIN,
  RECONCILE_UNKNOWN_STATE: UNCERTAIN,
  OPT_OUT_OWNERSHIP_CHANGED: UNCERTAIN,
  OPT_OUT_TARGET_UNREADABLE: UNCERTAIN,
  // internal
  INTERNAL_ERROR: INTERNAL,
  NOT_A_REGISTRATION: INTERNAL,
  REGISTRATION_NOT_PLANNED_HERE: INTERNAL,
  NOT_A_REFERRAL: INTERNAL,
  // monday refused the write (MONDAY_REJECTED_<monday code>)
  MONDAY_REJECTED_ColumnValueException: "monday סירב לערך באחת העמודות (למשל תווית חסרה). יש לבדוק את הערכים והלוח, ואז לאשר שוב.",
  MONDAY_REJECTED_USER_UNAUTHORIZED: "לחשבון של שירות העדכונים אין הרשאה ללוח. יש לפנות לתמיכה הטכנית.",
  MONDAY_REJECTED_missingRequiredPermissions: "לחשבון של שירות העדכונים אין הרשאה ללוח. יש לפנות לתמיכה הטכנית.",
};

/** Families of codes with a variable part. */
const PREFIX_TEXTS: Array<[prefix: string, text: string]> = [
  ["MONDAY_REJECTED_", "monday סירב לשמור את השינוי. יש לבדוק את הרשומה והלוח, ולפנות לתמיכה הטכנית אם זה חוזר."],
  ["INVALID_VALUE_", "ערך בבקשה אינו תקין. " + FIX_BY_HAND],
];

/** Codes are constants of this backend or monday error codes; anything else is not echoed. */
const safeCode = (code: string) => (/^[A-Za-z0-9_]{1,80}$/.test(code) ? code : "UNKNOWN");

/** True when the code has its own text (exact or by family), i.e. not the fallback. */
export function hasSpecificReason(code: string): boolean {
  return code in TEXTS || PREFIX_TEXTS.some(([p]) => code.startsWith(p));
}

export function failureReasonText(rawCode: string): string {
  const code = safeCode(rawCode);
  const text = TEXTS[code] ?? PREFIX_TEXTS.find(([p]) => code.startsWith(p))?.[1];
  return text ? `${text} [${code}]` : `שגיאה טכנית בהחלת השינוי. קוד לבירור: [${code}]`;
}

/** A text this backend wrote (ends with a code in brackets): only such a text is ever cleared. */
export function isServiceReason(text: string): boolean {
  return /\[[A-Za-z0-9_]{1,80}\]$/.test(text.trim());
}
