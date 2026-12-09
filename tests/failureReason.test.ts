import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { MondayRejectedError } from "../src/errors";
import { BOARDS, PARENT_BOARD_ID } from "../src/mapping/boards";
import { failureReasonText, hasSpecificReason, isServiceReason } from "../src/mapping/failureReasons";
import { DEFINITIVE } from "../src/monday/client";
import { PARENT, addSub, careerRecord, world, type World } from "./harness";

const REASON = "text_mm903ne6";
const reason = (w: World, id: string) => w.fake.col(id, REASON);
const reasonWrites = (w: World) => w.fake.mutations.filter((m) => m.kind === "change" && REASON in (m.args.values ?? {}));

// ---- every code the service can end a change with ---------------------------------------------------------------

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sources(p) : p.endsWith(".ts") ? [p] : [];
  });
}

/** Codes found in the source: error constructors (incl. ternaries), INVALID_VALUE_<conversion>, executor codes, monday codes. */
function allCodes(): string[] {
  const codes = new Set<string>();
  const literals = (s: string) => [...s.matchAll(/"([A-Za-z0-9_]+)"/g)].map((m) => m[1]!);
  for (const file of sources(join(__dirname, "..", "src"))) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/new (ValidationError|ManualReviewError|ManualOnlyError|DeferredError|ConversionError)\(([^)]*)\)/g)) {
      for (const lit of literals(m[2]!)) {
        if (lit.endsWith("_")) continue; // the "INVALID_VALUE_" prefix itself
        codes.add(m[1] === "ConversionError" ? `INVALID_VALUE_${lit}` : lit);
      }
    }
    // Codes the executor assigns itself (handleError) and fixed codes of error classes.
    if (/[\\/](executor|errors)\.ts$/.test(file))
      for (const m of src.matchAll(/\bcode = ([^;]*);/g)) for (const lit of literals(m[1]!)) if (!lit.endsWith("_")) codes.add(lit);
  }
  for (const c of DEFINITIVE) codes.add(`MONDAY_REJECTED_${c}`);
  return [...codes].sort();
}

describe("failure reason texts", () => {
  const codes = allCodes();

  it("the source scan finds the codes (guard against a broken scan)", () => {
    expect(codes.length).toBeGreaterThan(80);
    for (const c of ["GRADUATE_ALREADY_EXISTS", "UNMATCHED_GRADUATE", "TARGET_BUSY", "INVALID_VALUE_UNKNOWN_LABEL", "INVALID_VALUE_AMBIGUOUS_LABEL", "INTERNAL_ERROR", "UNCERTAIN_OUTCOME", "MONDAY_SEARCH_INCOMPLETE", "MONDAY_REJECTED_ColumnValueException"])
      expect(codes).toContain(c);
  });

  it.each(allCodes())("%s has its own Hebrew text ending with the code", (code) => {
    expect(hasSpecificReason(code)).toBe(true);
    const t = failureReasonText(code);
    expect(t.endsWith(` [${code}]`)).toBe(true);
    expect(t).not.toContain("קוד לבירור");
    expect(t).toMatch(/[֐-׿]/);
    expect(isServiceReason(t)).toBe(true);
  });

  it("the texts the owner gave", () => {
    expect(failureReasonText("GRADUATE_ALREADY_EXISTS")).toBe("תעודת הזהות כבר קיימת במאגר הבוגרים. יש לבדוק ידנית. [GRADUATE_ALREADY_EXISTS]");
    expect(failureReasonText("EMAIL_IN_USE")).toBe("כתובת המייל כבר רשומה אצל בוגר אחר. יש לבדוק ידנית. [EMAIL_IN_USE]");
  });

  it("fallback for any other code, and a code that is not a plain code is not echoed", () => {
    expect(hasSpecificReason("SOMETHING_NEW")).toBe(false);
    expect(failureReasonText("SOMETHING_NEW")).toBe("שגיאה טכנית בהחלת השינוי. קוד לבירור: [SOMETHING_NEW]");
    expect(failureReasonText("a@b.co 0541234567")).toBe("שגיאה טכנית בהחלת השינוי. קוד לבירור: [UNKNOWN]");
  });

  it("a staff text is not recognized as the service's own", () => {
    expect(isServiceReason("הבוגר ביקש לבטל")).toBe(false);
    expect(isServiceReason("")).toBe(false);
  });
});

// ---- written to the subitem ----------------------------------------------------------------------------------------

const ID = "039337423";
const EMAIL = "Noa.Tester@Example.com";
const FIRST = "נועה";
const LAST = "בדיקתית";
const EXT = "REQ-U-0A1B2C3D4E5F67";
/** An existing graduate's email: with it the record blocks (GRADUATE_ALREADY_EXISTS); without one it would be linked. */
const OTHER_EMAIL = "existing.grad@example.com";

function regWorld(opts: { failureReasonWrite?: boolean } = {}): World {
  const w = world({ reqType: "בוגר שלא זוהה", failureReasonWrite: opts.failureReasonWrite });
  w.fake.add(PARENT_BOARD_ID, PARENT, {
    req_type: "בוגר שלא זוהה",
    alumni_id: "",
    id_entered: ID,
    alumni_name: `${FIRST} ${LAST}`,
    ext_req_id: EXT,
    req_status: "ממתין לטיפול",
    color_mm9085gm: "טרם הוחל",
  });
  w.fake.schemas[BOARDS.alumni.id]!.push({ id: "last_name", type: "text" }, { id: "email_extra", type: "email" });
  w.fake.schemas[BOARDS.education.id]!.push(
    { id: "faculty", type: "dropdown", labels: [{ id: 1, label: "עיצוב" }, { id: 3, label: "אחר" }] },
    { id: "department", type: "dropdown", labels: [{ id: 1, label: "עיצוב תעשייתי" }] },
    { id: "degree_free", type: "text" },
  );
  return w;
}

const regSub = (w: World, fields: Record<string, string> = {}) =>
  addSub(w, {
    board: "",
    op: "הוספה",
    tech: "__new_record__",
    json: {
      schemaVersion: 1,
      operation: "create",
      fields: { first_name: FIRST, last_name: LAST, mobile: "054-7654321", email_main: EMAIL, department_estimate: "עיצוב תעשייתי", graduation_year_estimate: "2019", id_entered: ID, ...fields },
    },
    changeId: `CHG-${EXT}-001`,
  });

describe("failure reason on the subitem", () => {
  it("a failed change gets the reason; sync נכשל as before", async () => {
    const w = regWorld();
    w.fake.add(BOARDS.alumni.id, "250", { national_id: ID, email_main: OTHER_EMAIL });
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(reason(w, s)).toBe(failureReasonText("GRADUATE_ALREADY_EXISTS"));
    expect(w.fake.col(s, "color_mm90k1tq")).toBe("נכשל");
  });

  it("an ordinary update that fails gets its reason too", async () => {
    const w = world();
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "company", existing: "Atera", newValue: "X", target: "400" });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "TARGET_NOT_FOUND" });
    expect(reason(w, s)).toBe(failureReasonText("TARGET_NOT_FOUND"));
  });

  it("no ID, email, phone or name in any reason written", async () => {
    const texts: string[] = [];
    for (const setup of [
      (w: World) => w.fake.add(BOARDS.alumni.id, "250", { national_id: ID, email_main: OTHER_EMAIL }),
      (w: World) => w.fake.add(BOARDS.alumni.id, "250", { national_id: "314159260", email_main: EMAIL.toLowerCase() }),
      () => undefined,
    ]) {
      const w = regWorld();
      setup(w);
      const s = regSub(w, setup.length === 0 ? { mobile: "054.7654321" } : {});
      await w.exec.process(s);
      texts.push(reason(w, s) ?? "");
    }
    expect(texts.every((t) => t.length > 0)).toBe(true);
    for (const t of texts) for (const secret of [ID, "39337423", EMAIL, EMAIL.toLowerCase(), "7654321", FIRST, LAST]) expect(t).not.toContain(secret);
  });

  it("cleared when a later attempt succeeds", async () => {
    const w = regWorld();
    const s = regSub(w);
    w.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) throw new MondayRejectedError("ColumnValueException");
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "failed" });
    expect(reason(w, s)).toBe(failureReasonText("MONDAY_REJECTED_ColumnValueException"));
    w.fake.hooks.before = undefined;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(reason(w, s)).toBe("");
  });

  it("a text the service did not write is not cleared on success", async () => {
    const w = world();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "company", existing: "Atera", newValue: "X", target: "400" });
    w.fake.items.get(s)!.columns[REASON] = { type: "text", text: "הערה של הצוות", value: null };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(reason(w, s)).toBe("הערה של הצוות");
    expect(reasonWrites(w)).toHaveLength(0);
  });

  it("a staff rejection reason (decision נדחה) is never overwritten", async () => {
    const w = regWorld();
    const s = regSub(w);
    // The reviewer rejects and writes a reason while the change is running; then monday refuses the create.
    w.fake.hooks.before = (kind) => {
      if (kind === "create") {
        const sub = w.fake.items.get(s)!;
        sub.columns.color_mm90s5mz = { type: "status", text: "נדחה", value: null };
        sub.columns[REASON] = { type: "text", text: "הבוגר כבר טופל", value: null };
        throw new MondayRejectedError("ColumnValueException");
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "failed" });
    expect(reason(w, s)).toBe("הבוגר כבר טופל");
    expect(reasonWrites(w)).toHaveLength(0);
  });

  it("a failing reason write never changes the outcome", async () => {
    const w = regWorld();
    const orig = w.fake.changeColumns.bind(w.fake);
    w.fake.changeColumns = async (b, i, v) => {
      if (REASON in v) throw new MondayRejectedError("InvalidColumnIdException");
      return orig(b, i, v);
    };
    w.fake.add(BOARDS.alumni.id, "250", { national_id: ID, email_main: OTHER_EMAIL });
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(w.fake.col(s, "color_mm90k1tq")).toBe("נכשל");
    const w2 = regWorld();
    const orig2 = w2.fake.changeColumns.bind(w2.fake);
    w2.fake.changeColumns = async (b, i, v) => {
      if (REASON in v) throw new MondayRejectedError("InvalidColumnIdException");
      return orig2(b, i, v);
    };
    const s2 = regSub(w2);
    w2.fake.items.get(s2)!.columns[REASON] = { type: "text", text: failureReasonText("MUTATION_FAILED_NOT_APPLIED"), value: null };
    expect(await w2.exec.process(s2)).toMatchObject({ status: "applied" });
  });

  it("switch off: nothing is written to the reason column (failure, manual review, success)", async () => {
    const w = regWorld({ failureReasonWrite: false });
    w.fake.add(BOARDS.alumni.id, "250", { national_id: ID, email_main: OTHER_EMAIL });
    await w.exec.process(regSub(w));
    const u = world({ reqType: "בוגר שלא זוהה", failureReasonWrite: false });
    const su = addSub(u, { board: "בוגרים", op: "הוספה", field: "__new_record__", newValue: "{}" });
    expect(await u.exec.process(su)).toMatchObject({ status: "manual_review", code: "UNMATCHED_GRADUATE" });
    expect(u.fake.mutations).toHaveLength(0);
    const ok = regWorld({ failureReasonWrite: false });
    const so = regSub(ok);
    ok.fake.items.get(so)!.columns[REASON] = { type: "text", text: failureReasonText("MUTATION_FAILED_NOT_APPLIED"), value: null };
    expect(await ok.exec.process(so)).toMatchObject({ status: "applied" });
    expect([...reasonWrites(w), ...reasonWrites(ok)]).toHaveLength(0);
  });

  it("config: FAILURE_REASON_WRITE on by default, \"false\" turns it off", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).FAILURE_REASON_WRITE).toBe(true);
    expect(loadConfig({ ...base, FAILURE_REASON_WRITE: "false" }).FAILURE_REASON_WRITE).toBe(false);
    expect(() => loadConfig({ ...base, FAILURE_REASON_WRITE: "nope" })).toThrow(/FAILURE_REASON_WRITE/);
  });
});
