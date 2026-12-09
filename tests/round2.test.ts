import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { BOARDS } from "../src/mapping/boards";
import { GRAD, NID, addSub, world, type World } from "./harness";

// ---- item 1: English names on the alumni board ----------------------------------------------------------------------
const EN_FIRST = "text_mm9m9k96";
const EN_LAST = "text_mm9md2ee";

function withEnglishColumns(): World {
  const w = world();
  w.fake.schemas[BOARDS.alumni.id]!.push({ id: EN_FIRST, type: "text" }, { id: EN_LAST, type: "text" });
  return w;
}

describe("English names (shared spec 39, item 1)", () => {
  it("both columns are writable as text on the alumni board", () => {
    expect(BOARDS.alumni.writable[EN_FIRST]).toBe("text");
    expect(BOARDS.alumni.writable[EN_LAST]).toBe("text");
  });

  it.each([
    [EN_FIRST, "Dana"],
    [EN_LAST, "Levi-Cohen"],
  ])("an approved update of %s is written to the graduate's record", async (column, value) => {
    const w = withEnglishColumns();
    const s = addSub(w, { board: "בוגרים", op: "עדכון", field: column, existing: "", newValue: value, target: GRAD });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(GRAD, column)).toBe(value);
    expect(w.fake.col(s, "color_mm90k1tq")).toBe("בוצע");
    // only that one column on the alumni record
    const writes = w.fake.targetMutations();
    expect(writes).toHaveLength(1);
    expect(Object.keys(writes[0]!.args.values)).toEqual([column]);
  });

  it("an English name can be emptied", async () => {
    const w = withEnglishColumns();
    w.fake.items.get(GRAD)!.columns[EN_FIRST] = { type: "text", text: "Dana", value: null };
    const s = addSub(w, { board: "בוגרים", op: "עדכון", field: EN_FIRST, existing: "Dana", newValue: "", target: GRAD });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(GRAD, EN_FIRST) ?? "").toBe("");
  });

  it("a column missing on the live board fails closed (SCHEMA_DRIFT), nothing written", async () => {
    const w = world(); // the fake alumni schema without the two columns
    const s = addSub(w, { board: "בוגרים", op: "עדכון", field: EN_FIRST, existing: "", newValue: "Dana", target: GRAD });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "SCHEMA_DRIFT" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("guard: the identity columns stay not writable", async () => {
    const w = withEnglishColumns();
    const s = addSub(w, { board: "בוגרים", op: "עדכון", field: "national_id", existing: NID, newValue: "999", target: GRAD });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "COLUMN_NOT_WRITABLE" });
  });
});

// ---- item 5: department "אחר" in ordinary education changes ----------------------------------------------------------
const SHENKAR = "שנקר. הנדסה. עיצוב. אמנות";
const EDU = "500";

function educationWorld(withOtherLabel: boolean): World {
  const w = world();
  w.fake.schemas[BOARDS.education.id]!.push(
    { id: "faculty", type: "dropdown", labels: [{ id: 1, label: "עיצוב" }, { id: 2, label: "הנדסה" }, { id: 3, label: "אחר" }] },
    {
      id: "department",
      type: "dropdown",
      labels: [{ id: 1, label: "עיצוב תעשייתי" }, ...(withOtherLabel ? [{ id: 2, label: "אחר" }] : [])],
    },
    { id: "degree_free", type: "text" },
  );
  w.fake.add(BOARDS.education.id, EDU, { alumni_id: NID, institution: SHENKAR, faculty: "עיצוב", department: "עיצוב תעשייתי" });
  return w;
}

describe('department "אחר" in ordinary changes (shared spec 39, item 5)', () => {
  it("an approved update to department אחר writes the label (label on the board)", async () => {
    const w = educationWorld(true);
    const a = addSub(w, { board: "השכלה", op: "עדכון", field: "department", existing: "עיצוב תעשייתי", newValue: "אחר", target: EDU });
    const b = addSub(w, { board: "השכלה", op: "עדכון", field: "degree_free", existing: "", newValue: "עיצוב שיער", target: EDU });
    expect(await w.exec.process(a)).toMatchObject({ status: "applied" });
    expect(await w.exec.process(b)).toMatchObject({ status: "applied" });
    expect(w.fake.col(EDU, "department")).toBe("אחר");
    expect(w.fake.col(EDU, "degree_free")).toBe("עיצוב שיער");
    expect(w.fake.col(EDU, "faculty")).toBe("עיצוב"); // untouched
  });

  it("a new Shenkar education with department אחר is created with the label and degree_free, no faculty", async () => {
    const w = educationWorld(true);
    const s = addSub(w, {
      board: "השכלה",
      op: "הוספה",
      field: "__new_record__",
      newValue: JSON.stringify({ schemaVersion: 1, fields: { institution: SHENKAR, degree_type: "תואר ראשון", department: "אחר", degree_free: "תואר היסטורי" } }),
    });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const created = w.fake.mutations.find((m) => m.kind === "create" && m.args.boardId === BOARDS.education.id)!;
    expect(w.fake.col(created.args.id, "department")).toBe("אחר");
    expect(w.fake.col(created.args.id, "degree_free")).toBe("תואר היסטורי");
    expect(w.fake.col(created.args.id, "faculty")).toBeNull();
  });

  it("the label missing on the board: the change fails closed before any write (existing label check)", async () => {
    const w = educationWorld(false);
    const s = addSub(w, { board: "השכלה", op: "עדכון", field: "department", existing: "עיצוב תעשייתי", newValue: "אחר", target: EDU });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_VALUE_UNKNOWN_LABEL" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(w.fake.col(EDU, "department")).toBe("עיצוב תעשייתי");
  });

  it('config: REGISTRATION_DEPARTMENT_OTHER on by default, "false" turns it off, anything else refused', () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).REGISTRATION_DEPARTMENT_OTHER).toBe(true);
    expect(loadConfig({ ...base, REGISTRATION_DEPARTMENT_OTHER: "false" }).REGISTRATION_DEPARTMENT_OTHER).toBe(false);
    expect(() => loadConfig({ ...base, REGISTRATION_DEPARTMENT_OTHER: "nope" })).toThrow(/REGISTRATION_DEPARTMENT_OTHER/);
  });
});
