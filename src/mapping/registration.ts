/**
 * Fixed values for an unrecognized graduate's registration (portal request type "בוגר שלא זוהה").
 * See src/execution/registration.ts for how they are used.
 */

/** Education board `institution` label written for every registration. */
export const SHENKAR_INSTITUTION = "שנקר. הנדסה. עיצוב. אמנות";

/** Education board `faculty` label for a department that is not in the list (the portal's rule). */
export const FACULTY_OTHER = "אחר";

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
    "תואר שני באמנות רב תחומית",
    "עיצוב ופיתוח משחקים דיגיטליים",
  ],
  "הנדסה": [
    "הנדסת חומרים פולימרים",
    "הנדסת חשמל ואלקטרוניקה",
    "הנדסת תעשייה וניהול",
    "הנדסת תוכנה",
    "הנדסה כימית",
    "דו חוגי: הנדסת תוכנה והנדסת תעשייה וניהול",
    "תואר שני בהנדסת תוכנה",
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
