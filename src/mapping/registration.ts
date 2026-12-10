/**
 * Fixed values for an unrecognized graduate's registration (portal request type "בוגר שלא זוהה").
 * See src/execution/registration.ts for how they are used.
 */

/** Education board `institution` label written for every registration. */
export const SHENKAR_INSTITUTION = "שנקר. הנדסה. עיצוב. אמנות";

/**
 * Education board `faculty` label "אחר": written for an unlisted department only with REGISTRATION_DEPARTMENT_OTHER=false
 * (the previous rule). Legacy; never written otherwise.
 */
export const FACULTY_OTHER = "אחר";

/**
 * Education board `department` label for a department that is not in the list (shared spec 39, item 5): written with
 * the typed name in `degree_free` and the faculty empty. The label must exist on the board; a missing label fails the
 * change before anything is created (the normal label check).
 */
export const DEPARTMENT_OTHER = "אחר";

/**
 * Shenkar departments by faculty. Copied from the portal: client/src/portal-lib/taxonomies.json, key DEPARTMENTS
 * (same content as server/src/portal/taxonomies.json). Change both together. The faculty "אחר" has no departments.
 */
export const DEPARTMENTS: Record<string, string[]> = {
  "עיצוב": [
    "עיצוב אופנה",
    "עיצוב טקסטיל",
    "עיצוב פנים מבנה וסביבה",
    "עיצוב תכשיטים",
    "עיצוב תעשייתי",
    "תקשורת חזותית",
    "אמנות רב תחומית",
    "תואר שני בעיצוב",
    "עיצוב ופיתוח משחקים דיגיטליים",
    "הובלת מוסדות תרבות",
  ],
  "הנדסה": [
    "הנדסת חומרים פולימרים",
    "הנדסת חשמל ואלקטרוניקה",
    "הנדסת תעשייה וניהול",
    "הנדסת תוכנה",
    "הנדסה כימית",
    "הנדסת תוכנה והנדסת תעשייה וניהול",
    "מערכות בינה מלאכותית",
  ],
  "אחר": [],
};

/** The faculty of a listed department, or null when the text is not one of the listed departments. */
export function facultyOfDepartment(department: string): string | null {
  for (const [faculty, list] of Object.entries(DEPARTMENTS)) {
    if (list.includes(department)) return faculty;
  }
  return null;
}

/**
 * Israeli ID check: the same rule as the portal (server/src/portal/nationalIdCheck.ts), but only the 9-digit form is
 * accepted here because the portal always stores the ID padded to 9 digits.
 */
export function isValidIsraeliId(id: string): boolean {
  if (!/^[0-9]{9}$/.test(id) || /^0+$/.test(id)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const n = Number(id[i]) * ((i % 2) + 1);
    sum += n > 9 ? n - 9 : n;
  }
  return sum % 10 === 0;
}

/**
 * A passport-like ID as the portal's sign-in accepts it (server/src/portal/nationalIdCheck.ts, signInIdValue): 5 to 20
 * capital letters and digits, and not a valid Israeli ID. A registration accepts it only to link an existing record
 * (REGISTRATION_LINK_EMPTY_EMAIL). An approved referral (REFERRAL_TO_ALUMNI) can create a graduate with it, but only
 * when it has at least one letter (execution/registration.ts referralFriendId).
 */
export function isPassportLikeId(id: string): boolean {
  return /^[A-Z0-9]{5,20}$/.test(id) && !isValidIsraeliId(id);
}
