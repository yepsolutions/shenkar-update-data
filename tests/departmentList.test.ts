import { describe, expect, it } from "vitest";
import { educationFields } from "../src/execution/registration";
import { DEPARTMENTS, FACULTY_OTHER, facultyOfDepartment } from "../src/mapping/registration";

/**
 * The 17 program labels of the education board (5107220873, column "department"), as read by
 * the owner's query on 2026-12-07. "הובלת מוסדות תרבות" is under עיצוב by the importer's choice.
 */
const BOARD_LABELS: Record<string, string[]> = {
  "הנדסה": [
    "הנדסת תעשייה וניהול",
    "הנדסת תוכנה",
    "הנדסת תוכנה והנדסת תעשייה וניהול",
    "מערכות בינה מלאכותית",
    "הנדסת חומרים פולימרים",
    "הנדסה כימית",
    "הנדסת חשמל ואלקטרוניקה",
  ],
  "עיצוב": [
    "עיצוב אופנה",
    "תקשורת חזותית",
    "עיצוב טקסטיל",
    "עיצוב תעשייתי",
    "עיצוב תכשיטים",
    "עיצוב פנים מבנה וסביבה",
    "אמנות רב תחומית",
    "תואר שני בעיצוב",
    "עיצוב ופיתוח משחקים דיגיטליים",
    "הובלת מוסדות תרבות",
  ],
};
const GONE = [
  "דו חוגי: הנדסת תוכנה והנדסת תעשייה וניהול",
  "תואר שני באמנות רב תחומית",
  "תואר שני בהנדסת תוכנה",
];
const sorted = (a: string[] | undefined) => [...(a ?? [])].sort();

describe("department list = the education board's labels", () => {
  it("each faculty has exactly the board's labels; 17 in all; other has none", () => {
    expect(Object.keys(DEPARTMENTS)).toEqual(["עיצוב", "הנדסה", "אחר"]);
    expect(sorted(DEPARTMENTS["הנדסה"])).toEqual(sorted(BOARD_LABELS["הנדסה"]));
    expect(sorted(DEPARTMENTS["עיצוב"])).toEqual(sorted(BOARD_LABELS["עיצוב"]));
    expect(DEPARTMENTS[FACULTY_OTHER]).toEqual([]);
    expect(Object.values(DEPARTMENTS).flat()).toHaveLength(17);
  });

  it("each board label is written with its faculty and as the department", () => {
    for (const [faculty, labels] of Object.entries(BOARD_LABELS)) {
      for (const label of labels) {
        expect(facultyOfDepartment(label)).toBe(faculty);
        expect(educationFields({ department_estimate: label, graduation_year_estimate: "" } as never)).toMatchObject({
          faculty,
          department: label,
        });
      }
    }
  });

  it("the old double-major and master's items are gone: written as faculty other with the text kept", () => {
    for (const old of GONE) {
      expect(facultyOfDepartment(old)).toBe(null);
      const out = educationFields({ department_estimate: old, graduation_year_estimate: "" } as never);
      expect(out).toMatchObject({ faculty: FACULTY_OTHER, degree_free: old });
      expect(out.department).toBe(undefined);
    }
  });
});
