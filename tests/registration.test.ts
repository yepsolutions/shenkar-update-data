import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { MondayIncompleteError, MondayRejectedError, MondayUncertainError } from "../src/errors";
import { Executor } from "../src/execution/executor";
import { Worker } from "../src/execution/worker";
import { registrationEmailKey } from "../src/execution/registration";
import { createLogger, type Logger } from "../src/logger";
import { BOARDS, PARENT_BOARD_ID } from "../src/mapping/boards";
import { isPassportLikeId, isValidIsraeliId } from "../src/mapping/registration";
import { MondayClient } from "../src/monday/client";
import { SchemaGuard } from "../src/monday/schema";
import { Store } from "../src/store/store";
import { CHANGE_ID_RE, CHANGE_ID_RE_EXTENDED, changeIdPattern } from "../src/validation/change";
import { lost } from "./fakeMonday";
import { PARENT, addSub, world, type World } from "./harness";

// Test-only values (valid check digit; not a real person).
const ID = "039337423";
const STRIPPED = "39337423";
const EXT = "REQ-U-0A1B2C3D4E5F67";
const CHG = `CHG-${EXT}-001`;
const FIRST = "נועה";
const LAST = "בדיקתית";
const EMAIL = "Noa.Tester@Example.com";
const PHONE = "054-7654321";
const NAME = `${FIRST} ${LAST}`;
/** The email of an existing graduate record (not the request's). */
const OTHER_EMAIL = "existing.grad@example.com";

const FIELDS = {
  first_name: FIRST,
  last_name: LAST,
  mobile: PHONE,
  email_main: EMAIL,
  department_estimate: "עיצוב תעשייתי",
  graduation_year_estimate: "2019",
  note: "הערה חופשית",
  id_entered: ID,
};

const alumniItems = (w: World) => [...w.fake.items.values()].filter((i) => i.boardId === BOARDS.alumni.id);
const educationItems = (w: World) => [...w.fake.items.values()].filter((i) => i.boardId === BOARDS.education.id);
const creates = (w: World, boardId: string) => w.fake.mutations.filter((m) => m.kind === "create" && m.args.boardId === boardId);
const sync = (w: World, id: string) => w.fake.col(id, "color_mm90k1tq");
/** The only monday write is the staff reason (text_mm903ne6) of UNMATCHED_GRADUATE. */
const onlyReasonWritten = (w: World) =>
  w.fake.mutations.length === 1 &&
  JSON.stringify(Object.keys(w.fake.mutations[0]!.args.values)) === JSON.stringify(["text_mm903ne6"]) &&
  String(w.fake.mutations[0]!.args.values.text_mm903ne6).endsWith("[UNMATCHED_GRADUATE]");

/** The harness world, turned into a registration request as the portal writes it. */
function regWorld(
  opts: {
    registrationApply?: boolean;
    registrationLinkEmptyEmail?: boolean;
    registrationDepartmentOther?: boolean;
    registrationLinkEducation?: boolean;
    registrationLinkFillEmpty?: boolean;
    parent?: Record<string, string>;
  } = {},
): World {
  const w = world({
    reqType: "בוגר שלא זוהה",
    registrationApply: opts.registrationApply,
    registrationLinkEmptyEmail: opts.registrationLinkEmptyEmail,
    registrationDepartmentOther: opts.registrationDepartmentOther,
    registrationLinkEducation: opts.registrationLinkEducation,
    registrationLinkFillEmpty: opts.registrationLinkFillEmpty,
  });
  w.fake.add(PARENT_BOARD_ID, PARENT, {
    req_type: "בוגר שלא זוהה",
    alumni_id: "",
    id_entered: ID,
    alumni_name: NAME,
    contact_email: EMAIL,
    contact_phone: PHONE,
    ext_req_id: EXT,
    req_status: "ממתין לטיפול",
    color_mm9085gm: "טרם הוחל",
    ...opts.parent,
  });
  // Columns the registration writes that the shared fake schema does not list.
  w.fake.schemas[BOARDS.alumni.id]!.push({ id: "last_name", type: "text" }, { id: "email_extra", type: "email" });
  w.fake.schemas[BOARDS.education.id]!.push(
    { id: "faculty", type: "dropdown", labels: [{ id: 1, label: "עיצוב" }, { id: 2, label: "הנדסה" }, { id: 3, label: "אחר" }] },
    {
      id: "department",
      type: "dropdown",
      labels: [{ id: 1, label: "עיצוב תעשייתי" }, { id: 2, label: "הנדסת תוכנה" }, { id: 3, label: "אחר" }],
    },
    { id: "degree_free", type: "text" },
  );
  return w;
}

/** The registration subitem: target label empty (missing on the live board), operation הוספה, __new_record__. */
function regSub(
  w: World,
  over: { fields?: Record<string, string>; json?: unknown; board?: string; op?: "עדכון" | "הוספה" | "מחיקה"; tech?: string; target?: string; decision?: string; changeId?: string } = {},
): string {
  return addSub(w, {
    board: over.board ?? "",
    op: over.op ?? "הוספה",
    tech: over.tech ?? "__new_record__",
    json: over.json ?? { schemaVersion: 1, operation: "create", fields: { ...FIELDS, ...over.fields } },
    changeId: over.changeId ?? CHG,
    target: over.target ?? null,
    decision: over.decision,
  });
}

function executorWith(
  w: World,
  log: Logger,
  store: Store = w.store,
  registrationApply?: boolean,
  referralApply?: boolean,
  linkExtras?: boolean,
) {
  return new Executor({
    api: w.fake,
    store,
    schema: new SchemaGuard(w.fake, 600_000, () => w.clock.t),
    log,
    convert: { phoneCountry: "IL" },
    registrationApply,
    referralApply,
    registrationLinkEducation: linkExtras,
    registrationLinkFillEmpty: linkExtras,
  });
}

describe("registration: one approval creates the graduate", () => {
  it("creates exactly one Alumni record and one Education record with the right columns (listed department)", async () => {
    const w = regWorld();
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });

    const [a] = creates(w, BOARDS.alumni.id);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(a!.args.name).toBe(NAME);
    expect(Object.keys(a!.args.values).sort()).toEqual(["email_main", "first_name", "last_name", "mobile", "national_id"]);
    expect(a!.args.values.national_id).toBe(ID);
    expect(w.fake.col(a!.args.id, "first_name")).toBe(FIRST);
    expect(w.fake.col(a!.args.id, "last_name")).toBe(LAST);
    expect(w.fake.col(a!.args.id, "email_main")).toBe(EMAIL);
    expect(w.fake.col(a!.args.id, "mobile")).toBe("0547654321");

    const [e] = creates(w, BOARDS.education.id);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "department", "end_year", "faculty", "institution"]);
    expect(e!.args.values.alumni_id).toBe(ID);
    expect(w.fake.col(e!.args.id, "institution")).toBe("שנקר. הנדסה. עיצוב. אמנות");
    expect(w.fake.col(e!.args.id, "faculty")).toBe("עיצוב");
    expect(w.fake.col(e!.args.id, "department")).toBe("עיצוב תעשייתי");
    expect(w.fake.col(e!.args.id, "end_year")).toBe("2019");

    // subitem points at the new Alumni record; parent linked to the graduate; req_type untouched
    expect(w.fake.col(s, "text_mm90g839")).toBe(a!.args.id);
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
    expect(w.fake.col(PARENT, "req_type")).toBe("בוגר שלא זוהה");
    expect(w.fake.col(PARENT, "req_status")).toBe("ממתין לטיפול");
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("הושלם");
    expect(w.fake.targetMutations()).toHaveLength(2);
  });

  it("a department that is not listed: department אחר, the typed text in degree_free, no faculty", async () => {
    const w = regWorld();
    const s = regSub(w, { fields: { department_estimate: "עיצוב שיער" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [e] = creates(w, BOARDS.education.id);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "degree_free", "department", "end_year", "institution"]);
    expect(w.fake.col(e!.args.id, "department")).toBe("אחר");
    expect(w.fake.col(e!.args.id, "degree_free")).toBe("עיצוב שיער");
    expect(w.fake.col(e!.args.id, "faculty")).toBeNull();
  });

  it("REGISTRATION_DEPARTMENT_OTHER=false: a department that is not listed is faculty אחר + degree_free, as before", async () => {
    const w = regWorld({ registrationDepartmentOther: false });
    const s = regSub(w, { fields: { department_estimate: "עיצוב שיער" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [e] = creates(w, BOARDS.education.id);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "degree_free", "end_year", "faculty", "institution"]);
    expect(w.fake.col(e!.args.id, "faculty")).toBe("אחר");
    expect(w.fake.col(e!.args.id, "degree_free")).toBe("עיצוב שיער");
  });

  it("the department label אחר missing on the Education board: an unlisted department fails before anything is created", async () => {
    const w = regWorld();
    const dep = w.fake.schemas[BOARDS.education.id]!.find((c) => c.id === "department")!;
    dep.labels = dep.labels!.filter((l) => l.label !== "אחר");
    const s = regSub(w, { fields: { department_estimate: "עיצוב שיער" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_VALUE_UNKNOWN_LABEL" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it.each([true, false])("a listed department is written the same with the switch %s (guard)", async (on) => {
    const w = regWorld({ registrationDepartmentOther: on });
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [e] = creates(w, BOARDS.education.id);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "department", "end_year", "faculty", "institution"]);
    expect(w.fake.col(e!.args.id, "faculty")).toBe("עיצוב");
    expect(w.fake.col(e!.args.id, "department")).toBe("עיצוב תעשייתי");
  });

  it.each([["", "empty"], ["בערך 2010", "not a 4-digit year"]])("no end_year when the year is %j (%s)", async (year) => {
    const w = regWorld();
    const s = regSub(w, { fields: { graduation_year_estimate: year } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [e] = creates(w, BOARDS.education.id);
    expect(Object.keys(e!.args.values)).not.toContain("end_year");
    expect(Object.keys(e!.args.values)).not.toContain("degree_type");
  });

  it("a department label missing on the Education board fails before anything is created", async () => {
    const w = regWorld();
    const s = regSub(w, { fields: { department_estimate: "עיצוב אופנה" } }); // listed department, label absent in the fake board
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_VALUE_UNKNOWN_LABEL" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it("rejection creates nothing", async () => {
    const w = regWorld();
    const s = regSub(w, { decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "ignored", reason: "not_approved" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(w.fake.col(PARENT, "alumni_id")).toBe("");
  });

  it("approving again creates nothing new", async () => {
    const w = regWorld();
    const s = regSub(w);
    await w.exec.process(s);
    for (let i = 0; i < 3; i++) expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    expect(alumniItems(w).filter((i) => i.columns.national_id?.text === ID)).toHaveLength(1);
    expect(educationItems(w)).toHaveLength(1);
  });
});

describe("registration: duplicates", () => {
  it.each([
    ["9-digit form", ID],
    ["without leading zeros", STRIPPED],
  ])("an active Alumni record with the ID (%s) and an email blocks", async (_n, stored) => {
    const w = regWorld();
    // With an email: a record with none is linked instead (REGISTRATION_LINK_EMPTY_EMAIL, tests below).
    w.fake.add(BOARDS.alumni.id, "250", { national_id: stored, first_name: "קיים", email_main: OTHER_EMAIL });
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
    expect(w.fake.col(PARENT, "alumni_id")).toBe("");
  });

  it("an archived Alumni record with the ID does not block", async () => {
    const w = regWorld();
    w.fake.add(BOARDS.alumni.id, "250", { national_id: ID }, { state: "archived" });
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
  });

  it.each(["email_main", "email_extra"])("the email already in %s (other case) blocks", async (column) => {
    const w = regWorld();
    w.fake.add(BOARDS.alumni.id, "260", { national_id: "314159260", [column]: EMAIL.toLowerCase() });
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it("a longer email that only contains it does not block (exact check)", async () => {
    const w = regWorld();
    w.fake.add(BOARDS.alumni.id, "260", { national_id: "314159260", email_main: "x" + EMAIL.toLowerCase() });
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
  });
});

describe("registration: retries never duplicate", () => {
  it.each([BOARDS.alumni.id, BOARDS.education.id])("a lost answer from monday (create on %s) is reconciled", async (board) => {
    const w = regWorld();
    const s = regSub(w);
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === board) {
        w.fake.hooks.after = undefined;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(w.fake.col(s, "text_mm90g839")).toBe(creates(w, BOARDS.alumni.id)[0]!.args.id);
    expect(sync(w, s)).toBe("בוצע");
  });

  it.each([
    ["monday refuses", () => new MondayRejectedError("ColumnValueException"), "MONDAY_REJECTED_ColumnValueException"],
    ["answer lost, nothing created", () => new MondayUncertainError("timeout"), "MUTATION_FAILED_NOT_APPLIED"],
  ])("Alumni created, Education failed (%s): נכשל, then re-approval creates only Education", async (_n, err, code) => {
    const w = regWorld();
    const s = regSub(w);
    w.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) throw err();
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code });
    expect(sync(w, s)).toBe("נכשל");
    const alumniId = creates(w, BOARDS.alumni.id)[0]!.args.id;
    expect(w.fake.col(s, "text_mm90g839")).toBe(alumniId);
    expect(educationItems(w)).toHaveLength(0);
    expect(w.fake.col(PARENT, "alumni_id")).toBe(""); // linked only when both records exist

    w.fake.hooks.before = undefined;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(w.fake.col(s, "text_mm90g839")).toBe(alumniId);
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("lost local state, text_mm90g839 set: the Alumni record is adopted and only Education is created", async () => {
    const w = regWorld();
    const s = regSub(w);
    w.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) throw new MondayRejectedError("ColumnValueException");
    };
    await w.exec.process(s);
    w.fake.hooks.before = undefined;
    // The SQLite state is gone (e.g. a new container): a fresh store, same monday.
    const fresh = executorWith(w, createLogger("error", () => {}), new Store(":memory:", () => w.clock.t, 60_000, 5));
    expect(await fresh.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
  });

  it("lost local state after full success: approving again creates nothing", async () => {
    const w = regWorld();
    const s = regSub(w);
    await w.exec.process(s);
    const fresh = executorWith(w, createLogger("error", () => {}), new Store(":memory:", () => w.clock.t, 60_000, 5));
    expect(await fresh.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.targetMutations()).toHaveLength(2);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("text_mm90g839 pointing at a record of another ID stops the change", async () => {
    const w = regWorld();
    const s = regSub(w, { target: "200" }); // the harness graduate, another ID
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "REGISTRATION_RECORD_MISMATCH" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it.each([BOARDS.alumni.id, BOARDS.education.id])("crash right after the create on %s: recovery finishes without duplicates", async (board) => {
    const w = regWorld();
    const s = regSub(w);
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === board) {
        w.fake.hooks.after = undefined;
        throw new (class Kill extends Error {})("kill -9");
      }
    };
    await w.exec.process(s).catch(() => {});
    // model a true crash: processing, phase mutating, lease expired
    w.store.db.prepare("UPDATE changes SET state='processing', phase='mutating', lease_expires_at=0, lease_owner='dead' WHERE change_id=?").run(CHG);
    w.worker.recoverStale();
    await w.worker.drain();
    expect(w.store.get(CHG)!.state).toBe("applied");
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(w.fake.col(s, "text_mm90g839")).toBe(creates(w, BOARDS.alumni.id)[0]!.args.id);
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
  });

  it("the text_mm90g839 write fails after the Alumni create: the retry adopts it, nothing duplicated", async () => {
    const w = regWorld();
    const s = regSub(w);
    let fail = true;
    const orig = w.fake.changeColumns.bind(w.fake);
    w.fake.changeColumns = async (b, i, v) => {
      if (fail && "text_mm90g839" in v && !("color_mm90k1tq" in v)) throw new MondayUncertainError("down");
      return orig(b, i, v);
    };
    await expect(w.exec.process(s)).rejects.toThrow();
    fail = false;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
  });
});

describe("registration: recognized only by what is written", () => {
  it.each([
    ["operation עדכון", { op: "עדכון" as const }],
    ["a target board label", { board: "בוגרים" }],
    ["a column id instead of __new_record__", { tech: "first_name" }],
  ])("%s under בוגר שלא זוהה stays UNMATCHED_GRADUATE with no writes but the staff reason", async (_n, over) => {
    const w = regWorld();
    const s = regSub(w, over);
    expect(await w.exec.process(s)).toMatchObject({ status: "manual_review", code: "UNMATCHED_GRADUATE" });
    expect(onlyReasonWritten(w)).toBe(true);
  });

  it("the label בקשת זיהוי (once added on the board) is accepted too", async () => {
    const w = regWorld();
    expect(await w.exec.process(regSub(w, { board: "בקשת זיהוי" }))).toMatchObject({ status: "applied" });
  });

  it.each([
    // JSON copy equal to the parent's, so the ID itself is what fails (with REGISTRATION_LINK_EMPTY_EMAIL a 9-digit value
    // with a wrong check digit is passport-like: it is checked after the copies agree, and only links).
    ["invalid check digit on id_entered", { parent: { id_entered: "039337424" } }, { id_entered: "039337424" }, "INVALID_NATIONAL_ID"],
    ["JSON id_entered differs", {}, { id_entered: "314159260" }, "NATIONAL_ID_MISMATCH"],
    ["missing email", {}, { email_main: "" }, "REQUIRED_FIELD_MISSING"],
    ["missing last name", {}, { last_name: " " }, "REQUIRED_FIELD_MISSING"],
    ["parent linked to another ID", { parent: { alumni_id: "314159260" } }, {}, "PARENT_ALUMNI_ID_CONFLICT"],
    ["phone with dots", {}, { mobile: "054.7654321" }, "INVALID_VALUE_INVALID_PHONE"],
  ])("%s fails with nothing created", async (_n, worldOpts, fields, code) => {
    const w = regWorld(worldOpts as { parent?: Record<string, string> });
    const s = regSub(w, { fields: fields as Record<string, string> });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("an empty phone is allowed (mobile not written)", async () => {
    const w = regWorld();
    expect(await w.exec.process(regSub(w, { fields: { mobile: "" } }))).toMatchObject({ status: "applied" });
    expect(Object.keys(creates(w, BOARDS.alumni.id)[0]!.args.values)).not.toContain("mobile");
  });
});

describe("change ids", () => {
  it("accepts REQ-U- and REF- ids with the switch on; old ids unchanged", () => {
    for (const id of ["CHG-REQ-AB12CD34-001", "CHG-REQ-U-0A1B2C3D4E5F67-001", "CHG-REF-ABCDEF01234567-012"])
      expect(CHANGE_ID_RE_EXTENDED.test(id)).toBe(true);
    for (const id of ["CHG-REQ-U-0A1B-001", "CHG-REQ-U-0a1b2c3d4e5f67-001", "CHG-REF-XYZ-001", "CHG-REQ-AB12CD34-01", "CHG-REF-ABCDEF01234567"])
      expect(CHANGE_ID_RE_EXTENDED.test(id)).toBe(false);
    expect(CHANGE_ID_RE.test("CHG-REQ-AB12CD34-001")).toBe(true);
    expect(CHANGE_ID_RE.test("CHG-REQ-U-0A1B2C3D4E5F67-001")).toBe(false);
    expect(CHANGE_ID_RE.test("CHG-REF-ABCDEF01234567-001")).toBe(false);
  });

  it("a portal referral (REF-…) of a known graduate is applied (REFERRAL_TO_ALUMNI off: referrals item on approval)", async () => {
    const w = world({ referralToAlumni: false });
    w.fake.items.get(PARENT)!.columns.ext_req_id!.text = "REF-ABCDEF01234567";
    const s = addSub(w, {
      board: "הפניות בוגרים",
      op: "הוספה",
      field: "__new_record__",
      newValue: JSON.stringify({ schemaVersion: 1, fields: { ref_first: "שני", ref_last: "כהן", ref_phone: "054-555-5555" } }),
      changeId: "CHG-REF-ABCDEF01234567-001",
    });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
  });

  it("an old REQ-XXXXXXXX change is applied as before", async () => {
    const w = world();
    const s = addSub(w, { board: "תעסוקה", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { company: "Studio ABC" } }) });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
  });
});

describe("switch REGISTRATION_APPLY", () => {
  it("off: a registration is ignored as before (REQ-U id not accepted), no writes", async () => {
    const w = regWorld({ registrationApply: false });
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "ignored", reason: "invalid_change_id" });
    expect(w.fake.mutations).toHaveLength(0);
  });

  it("off: an unmatched request with an old-style id stays UNMATCHED_GRADUATE, no writes but the staff reason", async () => {
    const w = regWorld({ registrationApply: false, parent: { ext_req_id: "REQ-AB12CD34" } });
    const s = regSub(w, { changeId: "CHG-REQ-AB12CD34-001" });
    expect(await w.exec.process(s)).toMatchObject({ status: "manual_review", code: "UNMATCHED_GRADUATE" });
    expect(onlyReasonWritten(w)).toBe(true);
  });

  it("REFERRAL_APPLY off: a REF- referral is ignored as before", async () => {
    const w = world({ referralApply: false });
    w.fake.items.get(PARENT)!.columns.ext_req_id!.text = "REF-ABCDEF01234567";
    const s = addSub(w, { board: "הפניות בוגרים", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { ref_first: "שני" } }), changeId: "CHG-REF-ABCDEF01234567-001" });
    expect(await w.exec.process(s)).toMatchObject({ status: "ignored", reason: "invalid_change_id" });
    expect(w.fake.mutations).toHaveLength(0);
  });

  it("config: on by default, \"false\" turns it off, anything else is refused", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).REGISTRATION_APPLY).toBe(true);
    expect(loadConfig({ ...base, REGISTRATION_APPLY: "" }).REGISTRATION_APPLY).toBe(true);
    expect(loadConfig({ ...base, REGISTRATION_APPLY: "true" }).REGISTRATION_APPLY).toBe(true);
    expect(loadConfig({ ...base, REGISTRATION_APPLY: "false" }).REGISTRATION_APPLY).toBe(false);
    expect(loadConfig({ ...base, REGISTRATION_APPLY: "FALSE" }).REGISTRATION_APPLY).toBe(false);
    expect(() => loadConfig({ ...base, REGISTRATION_APPLY: "no" })).toThrow(/REGISTRATION_APPLY/);
  });
});

/** A second registration request (own parent and subitem), approved after the first. */
function secondRegistration(w: World, id: string, email: string): string {
  const ext = "REQ-U-FFFFFFFFFFFFFF";
  w.fake.add(PARENT_BOARD_ID, "102", {
    req_type: "בוגר שלא זוהה",
    alumni_id: "",
    id_entered: id,
    alumni_name: NAME,
    ext_req_id: ext,
    req_status: "ממתין לטיפול",
    color_mm9085gm: "טרם הוחל",
  });
  return addSub(w, {
    board: "",
    op: "הוספה",
    tech: "__new_record__",
    json: { schemaVersion: 1, operation: "create", fields: { ...FIELDS, id_entered: id, email_main: email } },
    changeId: `CHG-${ext}-001`,
    parent: "102",
  });
}

describe("registration: back-to-back duplicates while monday's search lags", () => {
  it("same ID: the second registration fails, one graduate", async () => {
    const w = regWorld();
    w.fake.searchLag = true;
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
    const s2 = secondRegistration(w, ID, "other.person@example.com");
    expect(await w.exec.process(s2)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(sync(w, s2)).toBe("נכשל");
  });

  it("same email with another ID: the second registration fails", async () => {
    const w = regWorld();
    w.fake.searchLag = true;
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
    const s2 = secondRegistration(w, "314159260", EMAIL.toUpperCase());
    expect(await w.exec.process(s2)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
  });

  it.each(["deleted", "archived"])("a stored record that was %s does not block", async (how) => {
    const w = regWorld();
    w.fake.searchLag = true;
    await w.exec.process(regSub(w));
    const first = creates(w, BOARDS.alumni.id)[0]!.args.id as string;
    if (how === "deleted") w.fake.items.delete(first);
    else w.fake.items.get(first)!.state = "archived";
    const s2 = secondRegistration(w, ID, EMAIL);
    expect(await w.exec.process(s2)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(2);
  });

  it("lost answer on the Alumni create while the search lags: fails at once, no repeated search (guard, review 49)", async () => {
    const w = regWorld();
    w.fake.searchLag = true;
    let once = true;
    w.fake.hooks.after = (kind, args) => {
      if (once && kind === "create" && args.boardId === BOARDS.alumni.id) {
        once = false;
        throw lost();
      }
    };
    const waits: number[] = [];
    const exec = new Executor({
      api: w.fake,
      store: w.store,
      schema: new SchemaGuard(w.fake, 600_000, () => w.clock.t),
      log: createLogger("error", () => {}),
      convert: { phoneCountry: "IL" },
      sleep: async (ms: number) => {
        waits.push(ms);
      },
    } as ConstructorParameters<typeof Executor>[0]);
    expect(await exec.process(regSub(w))).toMatchObject({ status: "failed", code: "MUTATION_FAILED_NOT_APPLIED" });
    expect(waits).toHaveLength(0);
  });

  it("the email is locked while another registration with it runs", async () => {
    const w = regWorld();
    const other = "CHG-REQ-U-AAAAAAAAAAAAAA-001";
    w.store.claim(other, "999", null); // a registration in progress (valid lease)
    expect(w.store.acquireLock(`email:${registrationEmailKey(EMAIL)}`, other)).toBe(true);
    const s2 = secondRegistration(w, "314159260", EMAIL);
    await expect(w.exec.process(s2)).rejects.toThrow("TARGET_BUSY");
    expect(w.fake.targetMutations()).toHaveLength(0);
  });
});

describe("fail closed when a search returns no board/page", () => {
  const client = (bodies: unknown[]) => {
    let n = 0;
    const f = (async () => new Response(JSON.stringify(bodies[Math.min(n++, bodies.length - 1)]), { status: 200 })) as unknown as typeof fetch;
    return new MondayClient({ token: "t".repeat(20), apiVersion: "2025-10", fetchImpl: f, sleep: async () => {}, readRetries: 0 });
  };
  const item = { id: 1, name: "n", state: "active", board: { id: 5 }, column_values: [] };

  it("email search (items_page): no board, no page, page without items → throws", async () => {
    for (const data of [{ boards: [] }, { boards: [{ items_page: null }] }, { boards: [{ items_page: { cursor: null } }] }, null])
      await expect(client([{ data }]).findItemsByText("5", "email_main", "a@b.co")).rejects.toBeInstanceOf(MondayIncompleteError);
    // a later page missing
    await expect(
      client([{ data: { boards: [{ items_page: { cursor: "c1", items: [item] } }] } }, { data: { next_items_page: null } }]).findItemsByText("5", "email_main", "a@b.co"),
    ).rejects.toBeInstanceOf(MondayIncompleteError);
  });

  it("ID search (items_page_by_column_values): no page → throws; a normal answer still works", async () => {
    await expect(client([{ data: { items_page_by_column_values: null } }]).findItemsByColumn("5", "national_id", "1")).rejects.toBeInstanceOf(MondayIncompleteError);
    await expect(
      client([{ data: { items_page_by_column_values: { cursor: "c1", items: [item] } } }, { data: {} }]).findItemsByColumn("5", "national_id", "1"),
    ).rejects.toBeInstanceOf(MondayIncompleteError);
    const ok = await client([{ data: { items_page_by_column_values: { cursor: null, items: [item] } } }]).findItemsByColumn("5", "national_id", "1");
    expect(ok.map((i) => i.id)).toEqual(["1"]);
    const empty = await client([{ data: { boards: [{ items_page: { cursor: null, items: [] } }] } }]).findItemsByText("5", "email_main", "a@b.co");
    expect(empty).toEqual([]);
  });

  it.each(["findItemsByText", "findItemsByColumn"] as const)("%s incomplete: the change fails, nothing created", async (method) => {
    const w = regWorld();
    w.fake[method] = async () => {
      throw new MondayIncompleteError("search returned no board/page");
    };
    const s = regSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "MONDAY_SEARCH_INCOMPLETE" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it("incomplete search while reconciling a lost create → manual review, no second record", async () => {
    const w = regWorld();
    const s = regSub(w);
    const search = w.fake.findItemsByColumn.bind(w.fake);
    let broken = false;
    w.fake.findItemsByColumn = async (...a) => {
      if (broken) throw new MondayIncompleteError("search returned no board/page");
      return search(...a);
    };
    w.fake.hooks.after = (kind) => {
      if (kind === "create") {
        w.fake.hooks.after = undefined;
        broken = true;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "manual_review", code: "MONDAY_SEARCH_INCOMPLETE" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
  });
});

describe("switches alone", () => {
  it("REGISTRATION_APPLY on, REFERRAL_APPLY off: registration applied, REF- ignored", async () => {
    const w = world({ reqType: "בוגר שלא זוהה", referralApply: false });
    expect(changeIdPattern({ registration: true, referral: false }).test("CHG-REF-ABCDEF01234567-001")).toBe(false);
    const r = regWorld();
    const ex = executorWith(r, createLogger("error", () => {}), r.store, true, false);
    expect(await ex.process(regSub(r))).toMatchObject({ status: "applied" });
    w.fake.items.get(PARENT)!.columns.ext_req_id!.text = "REF-ABCDEF01234567";
    w.fake.items.get(PARENT)!.columns.req_type!.text = "עדכון בוגר קיים";
    const ref = addSub(w, { board: "הפניות בוגרים", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { ref_first: "שני" } }), changeId: "CHG-REF-ABCDEF01234567-001" });
    expect(await w.exec.process(ref)).toMatchObject({ status: "ignored", reason: "invalid_change_id" });
  });

  it("REGISTRATION_APPLY off, REFERRAL_APPLY on: REF- applied, registration ignored", async () => {
    // REFERRAL_TO_ALUMNI off: the approval creates the referrals item, as before.
    const w = world({ registrationApply: false, referralToAlumni: false });
    w.fake.items.get(PARENT)!.columns.ext_req_id!.text = "REF-ABCDEF01234567";
    const ref = addSub(w, { board: "הפניות בוגרים", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { ref_first: "שני", ref_last: "כהן" } }), changeId: "CHG-REF-ABCDEF01234567-001" });
    expect(await w.exec.process(ref)).toMatchObject({ status: "applied" });
    const r = regWorld({ registrationApply: false });
    expect(await r.exec.process(regSub(r))).toMatchObject({ status: "ignored", reason: "invalid_change_id" });
    expect(r.fake.mutations).toHaveLength(0);
  });

  it("config: REFERRAL_APPLY on by default, \"false\" turns it off", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).REFERRAL_APPLY).toBe(true);
    expect(loadConfig({ ...base, REFERRAL_APPLY: "false" }).REFERRAL_APPLY).toBe(false);
    expect(loadConfig({ ...base, REFERRAL_APPLY: "false" }).REGISTRATION_APPLY).toBe(true);
    expect(() => loadConfig({ ...base, REFERRAL_APPLY: "off" })).toThrow(/REFERRAL_APPLY/);
  });
});

describe("registration: privacy", () => {
  it("no ID, email, phone or name in the logs", async () => {
    const lines: string[] = [];
    const log = createLogger("debug", (l) => lines.push(l));
    // success with a lost answer, a duplicate, a partial failure and its retry
    const a = regWorld();
    const sa = regSub(a);
    a.fake.hooks.after = (kind) => {
      if (kind === "create") {
        a.fake.hooks.after = undefined;
        throw lost();
      }
    };
    await executorWith(a, log).process(sa);
    const b = regWorld();
    b.fake.add(BOARDS.alumni.id, "250", { national_id: STRIPPED, email_main: OTHER_EMAIL });
    await executorWith(b, log).process(regSub(b));
    const c = regWorld();
    const sc = regSub(c);
    c.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) throw new MondayRejectedError("ColumnValueException");
    };
    const ec = executorWith(c, log);
    await ec.process(sc);
    c.fake.hooks.before = undefined;
    await ec.process(sc);

    expect(lines.length).toBeGreaterThan(5);
    const all = lines.join("\n");
    for (const secret of [ID, STRIPPED, EMAIL, EMAIL.toLowerCase(), "7654321", FIRST, LAST]) expect(all).not.toContain(secret);
  });

  it("the test ID is a valid Israeli ID (so the tests exercise the real check)", () => {
    expect(isValidIsraeliId(ID)).toBe(true);
    expect(isValidIsraeliId("039337424")).toBe(false);
    expect(isValidIsraeliId("39337423")).toBe(false); // only the 9-digit form, as the portal stores it
  });
});

// ---- record without an email: the request's email is written into it (REGISTRATION_LINK_EMPTY_EMAIL) -------------

const RECORD = "250";
const PASSPORT = "AB123456";
const alumniWrites = (w: World) => w.fake.mutations.filter((m) => m.kind === "change" && m.args.boardId === BOARDS.alumni.id);

/** A registration request (as the portal sends it) whose ID is on the existing record 250. */
function linkWorld(
  opts: { stored?: string; record?: Record<string, string>; id?: string; registrationLinkEmptyEmail?: boolean; extras?: boolean } = {},
): { w: World; s: string } {
  const id = opts.id ?? ID;
  // extras: REGISTRATION_LINK_EDUCATION and REGISTRATION_LINK_FILL_EMPTY together (undefined = on, the default).
  const w = regWorld({
    registrationLinkEmptyEmail: opts.registrationLinkEmptyEmail,
    registrationLinkEducation: opts.extras,
    registrationLinkFillEmpty: opts.extras,
    parent: { id_entered: id },
  });
  w.fake.add(BOARDS.alumni.id, RECORD, { national_id: opts.stored ?? id, first_name: "קיים", ...opts.record });
  const s = regSub(w, { fields: { id_entered: id } });
  return { w, s };
}

describe("registration: record found by the ID has no email (REGISTRATION_LINK_EMPTY_EMAIL)", () => {
  it("writes the request's email into the record's email_main; no new graduate, no Education record (education/fill switches off)", async () => {
    const { w, s } = linkWorld({ extras: false });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
    expect(creates(w, BOARDS.education.id)).toHaveLength(0);
    expect(w.fake.targetMutations()).toHaveLength(1);
    expect(Object.keys(alumniWrites(w)[0]!.args.values)).toEqual(["email_main"]);
    expect(alumniWrites(w)[0]!.args.itemId).toBe(RECORD);
    // done: parent linked to the graduate; the subitem does not point at a record it created
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
    expect(w.fake.col(PARENT, "req_type")).toBe("בוגר שלא זוהה");
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("הושלם");
    expect(w.fake.col(s, "text_mm90g839")).toBeNull();
    expect(w.fake.col(RECORD, "first_name")).toBe("קיים");
  });

  it("the record holds the ID without leading zeros: linked the same way", async () => {
    const { w, s } = linkWorld({ stored: STRIPPED });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
  });

  it("emails that are only spaces count as empty", async () => {
    const { w, s } = linkWorld({ record: { email_main: " ", email_extra: "" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL);
  });

  it.each(["email_main", "email_extra"])("the email in %s of another active record: EMAIL_IN_USE, nothing written", async (column) => {
    const { w, s } = linkWorld();
    w.fake.add(BOARDS.alumni.id, "260", { national_id: "314159260", [column]: EMAIL.toLowerCase() });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(w.fake.col(RECORD, "email_main")).toBeNull();
    expect(sync(w, s)).toBe("נכשל");
  });

  it("the email on a record a registration just created (search lags): EMAIL_IN_USE from the local list", async () => {
    const w = regWorld();
    w.fake.searchLag = true;
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" }); // creates a graduate with EMAIL
    w.fake.add(BOARDS.alumni.id, RECORD, { national_id: "314159260", first_name: "קיים" });
    const s2 = secondRegistration(w, "314159260", EMAIL);
    expect(await w.exec.process(s2)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    expect(w.fake.col(RECORD, "email_main")).toBeNull();
  });

  it("an email linked a moment ago is in use for the next registration (local list, search lags)", async () => {
    const { w, s } = linkWorld();
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    w.fake.hiddenFromSearch.add(RECORD); // the search does not show the new email yet
    const s2 = secondRegistration(w, "314159260", EMAIL);
    expect(await w.exec.process(s2)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
  });

  it("the record has an email (main or extra) at the check: GRADUATE_ALREADY_EXISTS as before", async () => {
    for (const record of [{ email_main: OTHER_EMAIL }, { email_extra: OTHER_EMAIL }] as Record<string, string>[]) {
      const { w, s } = linkWorld({ record });
      expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
      expect(w.fake.targetMutations()).toHaveLength(0);
    }
  });

  it("the record got an email after the check, before the write: GRADUATE_EMAIL_ADDED, nothing written", async () => {
    const { w, s } = linkWorld();
    w.fake.hooks.before = (kind, args) => {
      // Someone edits the record while the change starts (the first write is the subitem's בתהליך).
      if (kind === "change" && args.itemId === s) {
        w.fake.hooks.before = undefined;
        w.fake.items.get(RECORD)!.columns.email_extra = { type: "email", text: OTHER_EMAIL, value: null };
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_EMAIL_ADDED" });
    expect(alumniWrites(w)).toHaveLength(0);
    expect(w.fake.col(RECORD, "email_main")).toBeNull();
    expect(sync(w, s)).toBe("נכשל");
    expect(w.fake.col(s, "text_mm903ne6")).toBe(
      "בזמן האישור נוסף לרשומה מייל אחר. המייל מהבקשה לא נכתב, יש לבדוק ידנית. [GRADUATE_EMAIL_ADDED]",
    );
  });

  it("the record was archived after the check: GRADUATE_NOT_FOUND, nothing written", async () => {
    const { w, s } = linkWorld();
    w.fake.hooks.before = (kind, args) => {
      if (kind === "change" && args.itemId === s) {
        w.fake.hooks.before = undefined;
        w.fake.items.get(RECORD)!.state = "archived";
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_NOT_FOUND" });
    expect(alumniWrites(w)).toHaveLength(0);
  });

  it("the ID on several active records: GRADUATE_ALREADY_EXISTS as before, nothing written", async () => {
    const { w, s } = linkWorld();
    w.fake.add(BOARDS.alumni.id, "251", { national_id: STRIPPED });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("the ID not on the board: today's create path (a new graduate)", async () => {
    const w = regWorld();
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
  });

  it("passport-like ID: the record with exactly that text and no email is linked", async () => {
    const { w, s } = linkWorld({ id: PASSPORT });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL);
    expect(w.fake.col(PARENT, "alumni_id")).toBe(PASSPORT);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
  });

  it("passport-like ID never creates a graduate: not on the board (or other text) INVALID_NATIONAL_ID, with an email GRADUATE_ALREADY_EXISTS", async () => {
    for (const [stored, record, code] of [
      ["ZZ999999", {}, "INVALID_NATIONAL_ID"],
      ["ab123456", {}, "INVALID_NATIONAL_ID"],
      [PASSPORT, { email_main: OTHER_EMAIL }, "GRADUATE_ALREADY_EXISTS"],
    ] as const) {
      const { w, s } = linkWorld({ id: PASSPORT, stored, record });
      expect(await w.exec.process(s)).toMatchObject({ status: "failed", code });
      expect(w.fake.targetMutations()).toHaveLength(0);
    }
  });

  it("the record's main email is already the request's (other case): done, no second write (education/fill switches off)", async () => {
    const { w, s } = linkWorld({ record: { email_main: EMAIL.toLowerCase() }, extras: false });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
  });

  it("approving again, or with the local state lost, writes nothing more (education/fill switches off)", async () => {
    const { w, s } = linkWorld({ extras: false });
    await w.exec.process(s);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    const fresh = executorWith(w, createLogger("error", () => {}), new Store(":memory:", () => w.clock.t, 60_000, 5), undefined, undefined, false);
    expect(await fresh.process(s)).toMatchObject({ status: "applied" });
    expect(alumniWrites(w)).toHaveLength(1);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
  });

  it("a lost answer to the write is checked by reading the record: done, one write (education/fill switches off)", async () => {
    const { w, s } = linkWorld({ extras: false });
    w.fake.hooks.after = (kind, args) => {
      if (kind === "change" && args.boardId === BOARDS.alumni.id) {
        w.fake.hooks.after = undefined;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(alumniWrites(w)).toHaveLength(1);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("the write refused or not saved: נכשל, nothing written; approving again links", async () => {
    for (const err of [() => new MondayRejectedError("ColumnValueException"), () => new MondayUncertainError("timeout")]) {
      const { w, s } = linkWorld();
      w.fake.hooks.before = (kind, args) => {
        if (kind === "change" && args.boardId === BOARDS.alumni.id) throw err();
      };
      expect(await w.exec.process(s)).toMatchObject({ status: "failed" });
      expect(w.fake.col(RECORD, "email_main")).toBeNull();
      w.fake.hooks.before = undefined;
      expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
      expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL);
    }
  });

  it("crash right after the write: recovery finishes with no second write (education/fill switches off)", async () => {
    const { w, s } = linkWorld({ extras: false });
    w.fake.hooks.after = (kind, args) => {
      if (kind === "change" && args.boardId === BOARDS.alumni.id) {
        w.fake.hooks.after = undefined;
        throw new (class Kill extends Error {})("kill -9");
      }
    };
    await w.exec.process(s).catch(() => {});
    w.store.db.prepare("UPDATE changes SET state='processing', phase='mutating', lease_expires_at=0, lease_owner='dead' WHERE change_id=?").run(CHG);
    w.worker.recoverStale();
    await w.worker.drain();
    expect(w.store.get(CHG)!.state).toBe("applied");
    expect(alumniWrites(w)).toHaveLength(1);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
  });

  it("crash after the write was recorded as done (before the parent link): recovery finishes the parent (education/fill switches off)", async () => {
    const { w, s } = linkWorld({ extras: false });
    let failParent = true;
    const orig = w.fake.changeColumns.bind(w.fake);
    w.fake.changeColumns = async (b, i, v) => {
      if (failParent && b === PARENT_BOARD_ID && "alumni_id" in v) throw new MondayUncertainError("down");
      return orig(b, i, v);
    };
    await expect(w.exec.process(s)).rejects.toThrow();
    expect(w.store.get(CHG)!.phase).toBe("mutated");
    failParent = false;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(alumniWrites(w)).toHaveLength(1);
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
  });

  it("switch off: the old result (GRADUATE_ALREADY_EXISTS; a passport-like ID INVALID_NATIONAL_ID), nothing written", async () => {
    const a = linkWorld({ registrationLinkEmptyEmail: false });
    expect(await a.w.exec.process(a.s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(a.w.fake.targetMutations()).toHaveLength(0);
    const b = linkWorld({ id: PASSPORT, registrationLinkEmptyEmail: false });
    expect(await b.w.exec.process(b.s)).toMatchObject({ status: "failed", code: "INVALID_NATIONAL_ID" });
    expect(b.w.fake.targetMutations()).toHaveLength(0);
  });

  it("REGISTRATION_APPLY off: ignored as before, whatever this switch says", async () => {
    const w = regWorld({ registrationApply: false, registrationLinkEmptyEmail: true });
    w.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID });
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "ignored", reason: "invalid_change_id" });
    expect(w.fake.mutations).toHaveLength(0);
  });

  it("no ID or email in the logs of a link", async () => {
    const lines: string[] = [];
    const log = createLogger("debug", (l) => lines.push(l));
    const { w, s } = linkWorld();
    w.fake.hooks.after = (kind, args) => {
      if (kind === "change" && args.boardId === BOARDS.alumni.id) {
        w.fake.hooks.after = undefined;
        throw lost();
      }
    };
    expect(await executorWith(w, log).process(s)).toMatchObject({ status: "applied" });
    const p = linkWorld({ id: PASSPORT });
    await executorWith(p.w, log).process(p.s);
    expect(lines.join("\n")).toContain("registration_email_linked");
    for (const secret of [ID, STRIPPED, PASSPORT, EMAIL, EMAIL.toLowerCase()]) expect(lines.join("\n")).not.toContain(secret);
  });

  it("config: on by default, \"false\" turns it off, anything else is refused", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).REGISTRATION_LINK_EMPTY_EMAIL).toBe(true);
    expect(loadConfig({ ...base, REGISTRATION_LINK_EMPTY_EMAIL: "" }).REGISTRATION_LINK_EMPTY_EMAIL).toBe(true);
    expect(loadConfig({ ...base, REGISTRATION_LINK_EMPTY_EMAIL: "false" }).REGISTRATION_LINK_EMPTY_EMAIL).toBe(false);
    expect(() => loadConfig({ ...base, REGISTRATION_LINK_EMPTY_EMAIL: "off" })).toThrow(/REGISTRATION_LINK_EMPTY_EMAIL/);
  });

  it("the passport-like rule is the portal's: 5 to 20 capital letters/digits, not a valid Israeli ID", () => {
    for (const v of [PASSPORT, "ZZ999", "123456789", "039337424"]) expect(isPassportLikeId(v)).toBe(true);
    for (const v of [ID, "ab123456", "AB12", "A".repeat(21), "AB-12345", ""]) expect(isPassportLikeId(v)).toBe(false);
  });
});

// ---- link path: Education record and empty fields (REGISTRATION_LINK_EDUCATION, REGISTRATION_LINK_FILL_EMPTY) -------

const SHENKAR = "שנקר. הנדסה. עיצוב. אמנות";
const kill = () => new (class Kill extends Error {})("kill -9");
/** Alumni-board writes whose columns include `column`. */
const alumniWritesOf = (w: World, column: string) => alumniWrites(w).filter((m) => column in m.args.values);
/** Model a true crash after the hook fired: processing, phase mutating, lease expired; then recovery. */
async function crashAndRecover(w: World) {
  w.store.db.prepare("UPDATE changes SET state='processing', phase='mutating', lease_expires_at=0, lease_owner='dead' WHERE change_id=?").run(CHG);
  w.worker.recoverStale();
  await w.worker.drain();
}

describe("link path: the Education record (REGISTRATION_LINK_EDUCATION)", () => {
  it("after the email, creates the Education record as the create path does, linked to the graduate", async () => {
    const { w, s } = linkWorld();
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(Object.keys(alumniWrites(w)[0]!.args.values)).toEqual(["email_main"]); // the email first, as before
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
    const [e] = creates(w, BOARDS.education.id);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "department", "end_year", "faculty", "institution"]);
    expect(e!.args.values.alumni_id).toBe(ID);
    expect(e!.args.name).toBe(NAME);
    expect(w.fake.col(e!.args.id, "institution")).toBe(SHENKAR);
    expect(w.fake.col(e!.args.id, "faculty")).toBe("עיצוב");
    expect(w.fake.col(e!.args.id, "department")).toBe("עיצוב תעשייתי");
    expect(w.fake.col(e!.args.id, "end_year")).toBe("2019");
    // the email write comes before the create
    const order = w.fake.mutations.map((m) => (m.kind === "create" ? "create" : Object.keys(m.args.values).join("+")));
    expect(order.indexOf("email_main")).toBeLessThan(order.indexOf("create"));
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("הושלם");
    expect(w.fake.col(s, "text_mm90g839")).toBeNull(); // unchanged: the link path does not write the pointer
  });

  it("an unlisted department: department אחר + degree_free, no faculty (and faculty אחר with REGISTRATION_DEPARTMENT_OTHER=false)", async () => {
    for (const other of [true, false]) {
      const w = regWorld({ registrationDepartmentOther: other, parent: { id_entered: ID } });
      w.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים" });
      const s = regSub(w, { fields: { department_estimate: "עיצוב שיער" } });
      expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
      const [e] = creates(w, BOARDS.education.id);
      expect(w.fake.col(e!.args.id, "degree_free")).toBe("עיצוב שיער");
      expect(w.fake.col(e!.args.id, "department")).toBe(other ? "אחר" : null);
      expect(w.fake.col(e!.args.id, "faculty")).toBe(other ? null : "אחר");
    }
  });

  it("the record stores the ID without leading zeros: the Education record gets the same form", async () => {
    const { w, s } = linkWorld({ stored: STRIPPED });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.education.id)[0]!.args.values.alumni_id).toBe(STRIPPED);
  });

  it("passport-like ID: the Education record gets that ID", async () => {
    const { w, s } = linkWorld({ id: PASSPORT });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.education.id)[0]!.args.values.alumni_id).toBe(PASSPORT);
  });

  it.each([
    ["the 9-digit form", ID],
    ["the form without leading zeros", STRIPPED],
  ])("the graduate already has a Shenkar Education record (%s, other values): none created, logged", async (_n, owner) => {
    const lines: string[] = [];
    const { w, s } = linkWorld();
    w.fake.add(BOARDS.education.id, "700", { alumni_id: owner, institution: SHENKAR, end_year: "2010" });
    expect(await executorWith(w, createLogger("info", (l) => lines.push(l))).process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.education.id)).toHaveLength(0);
    expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL);
    expect(lines.some((l) => l.includes("link_education_skipped_existing"))).toBe(true);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("only another institution, or an archived Shenkar record: the Education record is created", async () => {
    const { w, s } = linkWorld();
    w.fake.add(BOARDS.education.id, "700", { alumni_id: ID, institution: "אוניברסיטת תל אביב" });
    w.fake.add(BOARDS.education.id, "701", { alumni_id: ID, institution: SHENKAR }, { state: "archived" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
  });

  it("a request without education data creates none; a year alone is education data", async () => {
    for (const [fields, n] of [
      [{ department_estimate: "", graduation_year_estimate: "" }, 0],
      [{ department_estimate: "", graduation_year_estimate: "בערך 2010" }, 0],
      [{ department_estimate: "", graduation_year_estimate: "2012" }, 1],
    ] as const) {
      const w = regWorld({ parent: { id_entered: ID } });
      w.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים" });
      const s = regSub(w, { fields: { ...fields } });
      expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
      expect(creates(w, BOARDS.education.id)).toHaveLength(n);
      if (n) expect(Object.keys(creates(w, BOARDS.education.id)[0]!.args.values).sort()).toEqual(["alumni_id", "end_year", "institution"]);
    }
  });

  it("a department label missing on the board fails before anything is written, like the create path", async () => {
    const w = regWorld({ parent: { id_entered: ID } });
    w.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים" });
    const s = regSub(w, { fields: { department_estimate: "עיצוב אופנה" } }); // listed, label absent in the fake board
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_VALUE_UNKNOWN_LABEL" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it("switch off alone: the fields are filled, no Education record", async () => {
    const w = regWorld({ registrationLinkEducation: false, parent: { id_entered: ID } });
    w.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים" });
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.education.id)).toHaveLength(0);
    expect(alumniWritesOf(w, "last_name")).toHaveLength(1);
  });
});

describe("link path: empty fields filled (REGISTRATION_LINK_FILL_EMPTY)", () => {
  it("writes last name and mobile where empty; the existing first name stays; national_id never written", async () => {
    const { w, s } = linkWorld();
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const fills = alumniWrites(w).filter((m) => !("email_main" in m.args.values));
    expect(fills).toHaveLength(1);
    expect(Object.keys(fills[0]!.args.values).sort()).toEqual(["last_name", "mobile"]);
    expect(fills[0]!.args.itemId).toBe(RECORD);
    expect(w.fake.col(RECORD, "first_name")).toBe("קיים");
    expect(w.fake.col(RECORD, "last_name")).toBe(LAST);
    expect(w.fake.col(RECORD, "mobile")).toBe("0547654321");
    for (const m of alumniWrites(w)) expect(Object.keys(m.args.values)).not.toContain("national_id");
  });

  it("never overwrites: a record with every field set gets the email only", async () => {
    const { w, s } = linkWorld({ record: { first_name: "קיים", last_name: "ותיק", mobile: "0501234567" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(alumniWrites(w).map((m) => Object.keys(m.args.values))).toEqual([["email_main"]]);
    expect(w.fake.col(RECORD, "last_name")).toBe("ותיק");
    expect(w.fake.col(RECORD, "mobile")).toBe("0501234567");
  });

  it("an invalid phone: ignored when the record has a mobile, fails before any write when it would be written", async () => {
    const a = regWorld({ parent: { id_entered: ID } });
    a.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים", mobile: "0501234567" });
    expect(await a.exec.process(regSub(a, { fields: { mobile: "054.7654321" } }))).toMatchObject({ status: "applied" });
    expect(a.fake.col(RECORD, "mobile")).toBe("0501234567");
    const b = regWorld({ parent: { id_entered: ID } });
    b.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים" });
    const sb = regSub(b, { fields: { mobile: "054.7654321" } });
    expect(await b.exec.process(sb)).toMatchObject({ status: "failed", code: "INVALID_VALUE_INVALID_PHONE" });
    expect(b.fake.targetMutations()).toHaveLength(0);
  });

  it("switch off alone: the Education record is created, no field is filled", async () => {
    const w = regWorld({ registrationLinkFillEmpty: false, parent: { id_entered: ID } });
    w.fake.add(BOARDS.alumni.id, RECORD, { national_id: ID, first_name: "קיים" });
    expect(await w.exec.process(regSub(w))).toMatchObject({ status: "applied" });
    expect(alumniWrites(w).map((m) => Object.keys(m.args.values))).toEqual([["email_main"]]);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
  });

  it("config: both on by default, \"false\" turns each off, anything else is refused", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    for (const key of ["REGISTRATION_LINK_EDUCATION", "REGISTRATION_LINK_FILL_EMPTY"] as const) {
      expect(loadConfig(base)[key]).toBe(true);
      expect(loadConfig({ ...base, [key]: "" })[key]).toBe(true);
      expect(loadConfig({ ...base, [key]: "false" })[key]).toBe(false);
      expect(() => loadConfig({ ...base, [key]: "no" })).toThrow(new RegExp(key));
    }
  });
});

describe("link path with Education and fill: repeats, lost answers and crashes never write twice", () => {
  /** Exactly one email write, one fill write and one Education record. */
  const once = (w: World) => {
    expect(alumniWritesOf(w, "email_main")).toHaveLength(1);
    expect(alumniWritesOf(w, "last_name")).toHaveLength(1);
    expect(creates(w, BOARDS.education.id)).toHaveLength(1);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
  };

  it("approving again, or with the local state lost: nothing more is written", async () => {
    const { w, s } = linkWorld();
    await w.exec.process(s);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    const fresh = executorWith(w, createLogger("error", () => {}), new Store(":memory:", () => w.clock.t, 60_000, 5));
    expect(await fresh.process(s)).toMatchObject({ status: "applied" });
    once(w);
  });

  it("a lost answer to the Education create is reconciled: one record", async () => {
    const { w, s } = linkWorld();
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) {
        w.fake.hooks.after = undefined;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    once(w);
  });

  it.each([
    ["monday refuses", () => new MondayRejectedError("ColumnValueException"), "MONDAY_REJECTED_ColumnValueException"],
    ["answer lost, nothing created", () => new MondayUncertainError("timeout"), "MUTATION_FAILED_NOT_APPLIED"],
  ])("the Education create fails (%s): נכשל with a reason; re-approval creates only the Education record", async (_n, err, code) => {
    const { w, s } = linkWorld();
    w.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) throw err();
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code });
    expect(sync(w, s)).toBe("נכשל");
    expect(w.fake.col(s, "text_mm903ne6")).toContain(`[${code}]`);
    expect(w.fake.col(RECORD, "email_main")).toBe(EMAIL); // the email and fields stay written
    expect(creates(w, BOARDS.education.id)).toHaveLength(0);
    w.fake.hooks.before = undefined;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    once(w);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(s, "text_mm903ne6")).toBe("");
  });

  it("crash right after the Education create: recovery reconciles it, no second record", async () => {
    const { w, s } = linkWorld();
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) {
        w.fake.hooks.after = undefined;
        throw kill();
      }
    };
    await w.exec.process(s).catch(() => {});
    expect(JSON.parse(w.store.get(CHG)!.intent!)).toMatchObject({ kind: "link_email", stage: "education" });
    const lines: string[] = [];
    w.store.db.prepare("UPDATE changes SET state='processing', phase='mutating', lease_expires_at=0, lease_owner='dead' WHERE change_id=?").run(CHG);
    const worker = new Worker(w.store, executorWith(w, createLogger("info", (l) => lines.push(l))), createLogger("error", () => {}), 1000, 3);
    worker.recoverStale();
    await worker.drain();
    // finished by the reconcile of the recorded create (not by validating again)
    expect(lines.filter((l) => l.includes('"reconciled"')).map((l) => JSON.parse(l).result)).toEqual(["applied"]);
    expect(w.store.get(CHG)!.state).toBe("applied");
    once(w);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(ID);
  });

  it.each([
    ["the email write", "email_main"],
    ["the fill write", "last_name"],
  ])("crash right after %s: recovery writes nothing twice and creates the Education record once", async (_n, column) => {
    const { w, s } = linkWorld();
    w.fake.hooks.after = (kind, args) => {
      if (kind === "change" && args.boardId === BOARDS.alumni.id && column in args.values) {
        w.fake.hooks.after = undefined;
        throw kill();
      }
    };
    await w.exec.process(s).catch(() => {});
    await crashAndRecover(w);
    expect(w.store.get(CHG)!.state).toBe("applied");
    once(w);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("a lost answer to the fill write is checked by reading the record: one write, then the Education record", async () => {
    const { w, s } = linkWorld();
    w.fake.hooks.after = (kind, args) => {
      if (kind === "change" && args.boardId === BOARDS.alumni.id && "last_name" in args.values) {
        w.fake.hooks.after = undefined;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    once(w);
  });

  it("the fill write refused or not saved: נכשל; re-approval fills and creates once", async () => {
    for (const err of [() => new MondayRejectedError("ColumnValueException"), () => new MondayUncertainError("timeout")]) {
      const { w, s } = linkWorld();
      w.fake.hooks.before = (kind, args) => {
        if (kind === "change" && args.boardId === BOARDS.alumni.id && "last_name" in args.values) throw err();
      };
      expect(await w.exec.process(s)).toMatchObject({ status: "failed" });
      expect(w.fake.col(RECORD, "last_name")).toBeNull();
      expect(creates(w, BOARDS.education.id)).toHaveLength(0);
      w.fake.hooks.before = undefined;
      expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
      once(w);
    }
  });

  it("no ID, email, phone or name in the logs", async () => {
    const lines: string[] = [];
    const log = createLogger("debug", (l) => lines.push(l));
    const { w, s } = linkWorld();
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id) {
        w.fake.hooks.after = undefined;
        throw lost();
      }
    };
    await executorWith(w, log).process(s);
    const e = linkWorld();
    e.w.fake.add(BOARDS.education.id, "700", { alumni_id: ID, institution: SHENKAR });
    await executorWith(e.w, log).process(e.s);
    const all = lines.join("\n");
    for (const event of ["registration_link_fields_filled", "registration_link_education_created", "link_education_skipped_existing"])
      expect(all).toContain(event);
    for (const secret of [ID, STRIPPED, EMAIL, EMAIL.toLowerCase(), "7654321", FIRST, LAST]) expect(all).not.toContain(secret);
  });
});
