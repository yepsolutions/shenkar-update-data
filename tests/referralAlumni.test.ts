import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import { DeferredError } from "../src/errors";
import { Executor } from "../src/execution/executor";
import { syncParentOnce } from "../src/execution/parentStatus";
import { silentLogger } from "../src/logger";
import { BOARDS, PARENT_BOARD_ID, SUBITEM_BOARD_ID } from "../src/mapping/boards";
import { SchemaGuard } from "../src/monday/schema";
import { Store } from "../src/store/store";
import { lost } from "./fakeMonday";
import { GRAD, NID, PARENT, addSub, careerRecord, world, type World } from "./harness";

// Spec 45 (REFERRAL_TO_ALUMNI): refer-a-friend approval with the friend's national ID. Test-only values.
const FRIEND_ID = "039337423"; // valid check digit; not a real person
const FRIEND_EMAIL = "friend.tester@example.com";
const FIRST = "שני";
const LAST = "כהן";
const ID_COL = "text_mm9xcf6x";
const EMAIL_COL = "text_mm9xv78";
const CLOSURE_COL = "color_mm9xfgn1";
const REFERRER_COL = "text_mm9xezb8";
const DETAILS_COL = "long_text_mm9xtrbq"; // spec 46: approved details (JSON), written by the approval app
const REASON = "text_mm903ne6";

const creates = (w: World, boardId: string) => w.fake.mutations.filter((m) => m.kind === "create" && m.args.boardId === boardId);
const sync = (w: World, id: string) => w.fake.col(id, "color_mm90k1tq");
const reason = (w: World, id: string) => w.fake.col(id, REASON) ?? "";

/** The harness world with the new columns and labels on the boards (as the owner adds them). */
function refWorld(opts: { referralToAlumni?: boolean } = {}): World {
  const w = world(opts);
  const sub = w.fake.schemas[SUBITEM_BOARD_ID]!;
  sub.push(
    { id: ID_COL, type: "text" },
    { id: EMAIL_COL, type: "text" },
    { id: CLOSURE_COL, type: "status", labels: [{ id: 1, label: "בוגר קיים" }] },
    { id: DETAILS_COL, type: "long_text" },
  );
  w.fake.schemas[BOARDS.alumni.id]!.push(
    { id: "last_name", type: "text" },
    { id: "email_extra", type: "email" },
    { id: REFERRER_COL, type: "text" },
  );
  // The Education columns the registration create path writes (as in registration.test.ts).
  w.fake.schemas[BOARDS.education.id]!.push(
    { id: "faculty", type: "dropdown", labels: [{ id: 1, label: "עיצוב" }, { id: 2, label: "הנדסה" }, { id: 3, label: "אחר" }] },
    {
      id: "department",
      type: "dropdown",
      labels: [{ id: 1, label: "עיצוב תעשייתי" }, { id: 2, label: "הנדסת תוכנה" }, { id: 3, label: "אחר" }],
    },
    { id: "degree_free", type: "text" },
  );
  w.fake.schemas[BOARDS.referrals.id]!.push({
    id: "handling_status",
    type: "status",
    labels: [{ id: 1, label: "חדש" }, { id: 2, label: "אינו בוגר" }],
  });
  return w;
}

/**
 * A referral subitem as the portal writes it, with the approval app's columns. details (spec 46): undefined = the default
 * approved details (the friend's names only), null = the column left empty, a string = written verbatim.
 */
function refSub(
  w: World,
  over: {
    friendId?: string;
    friendEmail?: string;
    closed?: boolean;
    decision?: string;
    target?: string;
    changeId?: string;
    details?: Record<string, unknown> | string | null;
  } = {},
): string {
  const id = addSub(w, {
    board: "הפניות בוגרים",
    op: "הוספה",
    field: "__new_record__",
    newValue: JSON.stringify({ schemaVersion: 1, fields: { ref_first: FIRST, ref_last: LAST, ref_phone: "054-555-5555" } }),
    decision: over.decision,
    target: over.target,
    changeId: over.changeId,
  });
  setCol(w, id, ID_COL, over.friendId ?? FRIEND_ID);
  setCol(w, id, EMAIL_COL, over.friendEmail ?? FRIEND_EMAIL);
  if (over.closed) w.fake.items.get(id)!.columns[CLOSURE_COL] = { type: "status", text: "בוגר קיים", value: { index: 1 } };
  if (over.details !== null) setDetails(w, id, over.details ?? { v: 1, first: FIRST, last: LAST });
  return id;
}

/** The approved-details column as monday returns a Long Text column (text, and value {"text": ...}). */
function setDetails(w: World, id: string, details: Record<string, unknown> | string) {
  const json = typeof details === "string" ? details : JSON.stringify(details);
  w.fake.items.get(id)!.columns[DETAILS_COL] = { type: "long_text", text: json, value: { text: json } };
}

function setCol(w: World, id: string, col: string, value: string) {
  w.fake.items.get(id)!.columns[col] = { type: "text", text: value, value: null };
}
function setDecision(w: World, id: string, label: string) {
  w.fake.items.get(id)!.columns.color_mm90s5mz = { type: "status", text: label, value: null };
}

/** A second executor on the same monday with a new, empty local state (state lost). */
function freshExecutor(w: World): Executor {
  return new Executor({
    api: w.fake,
    store: new Store(":memory:", () => w.clock.t, 60_000, 5),
    schema: new SchemaGuard(w.fake, 600_000, () => w.clock.t),
    log: silentLogger,
    convert: { phoneCountry: "IL" },
  });
}

describe("REFERRAL_TO_ALUMNI: approved referral creates the friend as a graduate", () => {
  it("one Alumni record with exactly ID, names, email and the referrer's ID; no referrals item", async () => {
    const w = refWorld();
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(0);
    const [a] = creates(w, BOARDS.alumni.id);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(a!.args.name).toBe(`${FIRST} ${LAST}`); // the friend's name, never the referrer's ("דנה לוי")
    expect(Object.keys(a!.args.values).sort()).toEqual(["email_main", "first_name", "last_name", "national_id", REFERRER_COL].sort());
    expect(a!.args.values.national_id).toBe(FRIEND_ID);
    expect(w.fake.col(a!.args.id, "first_name")).toBe(FIRST);
    expect(w.fake.col(a!.args.id, "last_name")).toBe(LAST);
    expect(w.fake.col(a!.args.id, "email_main")).toBe(FRIEND_EMAIL);
    // exactly the national_id text of the referrer's own record (leading zero kept)
    expect(w.fake.col(a!.args.id, REFERRER_COL)).toBe(w.fake.col(GRAD, "national_id"));
    expect(w.fake.col(a!.args.id, REFERRER_COL)).toBe(NID);
    expect(w.fake.targetMutations()).toHaveLength(1);
    expect(w.fake.col(s, "text_mm90g839")).toBe(a!.args.id);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(NID); // the parent stays the referrer's request
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("הושלם");
  });

  it("a digits-only ID without its leading zero is written in the 9-digit form", async () => {
    const w = refWorld();
    const s = refSub(w, { friendId: "39337423" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)[0]!.args.values.national_id).toBe(FRIEND_ID);
  });

  it.each([
    ["ID", { friendId: "" }],
    ["email", { friendEmail: "" }],
  ])("missing friend %s (approved in monday directly): fails with the new reason, nothing written", async (_n, over) => {
    const w = refWorld();
    const s = refSub(w, over);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "REFERRAL_DETAILS_MISSING" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
    expect(reason(w, s)).toBe("יש לאשר את ההפניה מאפליקציית האישורים (חסרים ת.ז., מייל או פרטים מאושרים). [REFERRAL_DETAILS_MISSING]");
  });

  it("an invalid ID fails (INVALID_NATIONAL_ID), nothing written", async () => {
    const w = refWorld();
    const s = refSub(w, { friendId: "12-34" });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_NATIONAL_ID" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("ID already on the Alumni board (stored without the leading zero): GRADUATE_ALREADY_EXISTS, nothing written", async () => {
    const w = refWorld();
    w.fake.add(BOARDS.alumni.id, "250", { national_id: "39337423", first_name: "קיים" });
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("email already a graduate's extra email: EMAIL_IN_USE, nothing written", async () => {
    const w = refWorld();
    w.fake.add(BOARDS.alumni.id, "251", { national_id: "111111118", email_extra: { text: FRIEND_EMAIL.toUpperCase(), value: null } });
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("lost answer on the create: reconciled from monday, exactly one record; a repeat creates nothing", async () => {
    const w = refWorld();
    const s = refSub(w);
    let once = true;
    w.fake.hooks.after = (kind) => {
      if (kind === "create" && once) {
        once = false;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
  });

  it("crash after the create (lease expired): the resume reconciles, no second record", async () => {
    const w = refWorld();
    const s = refSub(w);
    w.fake.hooks.after = (kind) => {
      if (kind === "create") throw new Error("process crashed");
    };
    // An unexpected error while mutating: manual review, never a blind retry.
    expect(await w.exec.process(s)).toMatchObject({ status: "manual_review" });
    w.fake.hooks.after = undefined;
    // Same situation as a crash: the row is put back in processing/mutating with an expired lease.
    w.store.db.prepare("UPDATE changes SET state='processing', lease_expires_at=0").run();
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(w.fake.col(s, "text_mm90g839")).toBe(creates(w, BOARDS.alumni.id)[0]!.args.id);
  });

  it("local state lost after the create: the record named in text_mm90g839 is adopted, no second record", async () => {
    const w = refWorld();
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    setCol(w, s, "color_mm90k1tq", "נכשל");
    expect(await freshExecutor(w).process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
  });

  it("search lag: a second referral of the same friend right after is stopped by the local list", async () => {
    const w = refWorld();
    w.fake.searchLag = true;
    expect(await w.exec.process(refSub(w))).toMatchObject({ status: "applied" });
    const s2 = refSub(w, { friendEmail: "other.friend@example.com" });
    expect(await w.exec.process(s2)).toMatchObject({ status: "failed", code: "GRADUATE_ALREADY_EXISTS" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
  });

  it("fix and approve again (45A): pending, new email written, approved again → applied", async () => {
    const w = refWorld();
    w.fake.add(BOARDS.alumni.id, "251", { national_id: "111111118", email_main: { text: FRIEND_EMAIL, value: null } });
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "EMAIL_IN_USE" });
    setDecision(w, s, "ממתין לאישור");
    setCol(w, s, EMAIL_COL, "fixed.friend@example.com");
    setDecision(w, s, "מאושר");
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.col(creates(w, BOARDS.alumni.id)[0]!.args.id, "email_main")).toBe("fixed.friend@example.com");
    expect(reason(w, s)).toBe(""); // the earlier failure reason is cleared
  });
});

describe("REFERRAL_TO_ALUMNI: rejected referral", () => {
  it("creates the referrals item as today's approval does, plus handling_status אינו בוגר; then בוצע", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
    const [r] = creates(w, BOARDS.referrals.id);
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
    expect(r!.args.name).toBe(`${FIRST} ${LAST}`);
    expect(Object.keys(r!.args.values).sort()).toEqual(["handling_status", "ref_first", "ref_last", "ref_phone", "referrer_id"]);
    expect(r!.args.values.referrer_id).toBe(NID);
    expect(w.fake.col(r!.args.id, "handling_status")).toBe("אינו בוגר");
    expect(w.fake.col(s, "text_mm90g839")).toBe(r!.args.id);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("הושלם");
  });

  it("closed as בוגר קיים: nothing written on any board, the change is בוצע", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה", closed: true });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("lost answer on the create: reconciled, exactly one referrals item", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה" });
    let once = true;
    w.fake.hooks.after = (kind) => {
      if (kind === "create" && once) {
        once = false;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
  });

  it("the parent refresh does not mark a rejected referral בוצע before its item exists", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה" });
    await w.exec.refreshParentOfSubitem(s);
    expect(sync(w, s)).toBe("טרם בוצע");
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("בתהליך"); // counted as queued work
    await w.exec.process(s);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "color_mm9085gm")).toBe("הושלם");
  });

  it("a failed rejection shows נכשל and its reason; a staff member's rejection text is never replaced", async () => {
    const w = refWorld();
    w.fake.schemas[BOARDS.referrals.id] = w.fake.schemas[BOARDS.referrals.id]!.filter((c) => c.id !== "ref_phone");
    const s = refSub(w, { decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "SCHEMA_DRIFT" });
    expect(sync(w, s)).toBe("נכשל");
    expect(reason(w, s)).toMatch(/\[SCHEMA_DRIFT\]$/);
    const s2 = refSub(w, { decision: "נדחה" });
    setCol(w, s2, REASON, "לא עומד בתנאים");
    expect(await w.exec.process(s2)).toMatchObject({ status: "failed" });
    expect(reason(w, s2)).toBe("לא עומד בתנאים");
  });

  it("a rejected change that is not a referral is still ignored, no write (guard)", async () => {
    const w = refWorld();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "job_title", newValue: "x", target: "400", decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "ignored", reason: "not_approved" });
    expect(w.fake.mutations).toHaveLength(0);
  });
});

describe("REFERRAL_TO_ALUMNI: late flips (decision changed after the change was applied)", () => {
  const FLIP = "ההחלטה שונתה אחרי הביצוע. לא בוצע שינוי נוסף. [DECISION_CHANGED_AFTER_APPLIED]";

  it("approved and applied, then rejected: no write on either board, נכשל with the reason; set back → בוצע again", async () => {
    const w = refWorld();
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const before = w.fake.targetMutations().length;
    setDecision(w, s, "נדחה");
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(w.fake.targetMutations()).toHaveLength(before);
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
    expect(reason(w, s)).toBe(FLIP);
    // the parent refresh leaves it נכשל (not the rejection backfill)
    await w.exec.refreshParentOfSubitem(s);
    expect(sync(w, s)).toBe("נכשל");
    setDecision(w, s, "מאושר");
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    expect(sync(w, s)).toBe("בוצע");
    expect(reason(w, s)).toBe("");
    expect(w.fake.targetMutations()).toHaveLength(before);
  });

  it("rejected and applied (referrals item), then approved: no graduate created, נכשל", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    setDecision(w, s, "מאושר");
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
    expect(sync(w, s)).toBe("נכשל");
  });

  it("closed (nothing written), then approved: no graduate created, נכשל", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה", closed: true });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    setDecision(w, s, "מאושר");
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("without the local state, the flip is found from monday: the record in text_mm90g839 is on the other board", async () => {
    const w = refWorld();
    const a = refSub(w);
    expect(await w.exec.process(a)).toMatchObject({ status: "applied" });
    const r = refSub(w, { decision: "נדחה", friendId: "111111118", friendEmail: "r@example.com" });
    expect(await w.exec.process(r)).toMatchObject({ status: "applied" });
    const n = w.fake.targetMutations().length;
    setDecision(w, a, "נדחה");
    setDecision(w, r, "מאושר");
    const fresh = freshExecutor(w);
    expect(await fresh.process(a)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(await fresh.process(r)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(w.fake.targetMutations()).toHaveLength(n);
  });

  it("without the local state, closed and then approved: the closure label stops it", async () => {
    const w = refWorld();
    const s = refSub(w, { closed: true });
    expect(await freshExecutor(w).process(s)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("an applied referral from before the switch (referrals item on approval), then rejected: no write, נכשל", async () => {
    const w = refWorld({ referralToAlumni: false });
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
    const on = new Executor({
      api: w.fake,
      store: w.store,
      schema: new SchemaGuard(w.fake, 600_000, () => w.clock.t),
      log: silentLogger,
      convert: { phoneCountry: "IL" },
    });
    setDecision(w, s, "נדחה");
    expect(await on.process(s)).toMatchObject({ status: "failed", code: "DECISION_CHANGED_AFTER_APPLIED" });
    expect(w.fake.targetMutations()).toHaveLength(1);
  });
});

describe("REFERRAL_TO_ALUMNI: schema and labels fail closed", () => {
  it.each([
    ["the friend ID column", SUBITEM_BOARD_ID, ID_COL, "מאושר"],
    ["the friend email column", SUBITEM_BOARD_ID, EMAIL_COL, "מאושר"],
    ["the closure column", SUBITEM_BOARD_ID, CLOSURE_COL, "נדחה"],
    ["the referrer column on Alumni", BOARDS.alumni.id, REFERRER_COL, "מאושר"],
    ["handling_status on referrals", BOARDS.referrals.id, "handling_status", "נדחה"],
  ])("%s missing: SCHEMA_DRIFT, nothing written on a target board", async (_n, board, col, decision) => {
    const w = refWorld();
    w.fake.schemas[board] = w.fake.schemas[board]!.filter((c) => c.id !== col);
    const s = refSub(w, { decision });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "SCHEMA_DRIFT" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it.each([
    ["אינו בוגר on handling_status", BOARDS.referrals.id, "handling_status", "אינו בוגר", "נדחה"],
    ["בוגר קיים on the closure column", SUBITEM_BOARD_ID, CLOSURE_COL, "בוגר קיים", "מאושר"],
  ])("label %s missing: SCHEMA_DRIFT, nothing written", async (_n, board, col, label, decision) => {
    const w = refWorld();
    const def = w.fake.schemas[board]!.find((c) => c.id === col)!;
    def.labels = def.labels!.filter((l) => l.label !== label);
    const s = refSub(w, { decision });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "SCHEMA_DRIFT" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });
});

// Spec 46: the approved details (long_text_mm9xtrbq) the approval app writes before the decision. Test-only values.
const D_FIRST = "נועה";
const D_LAST = "ברק";
const educationCreates = (w: World) => creates(w, BOARDS.education.id);

describe("spec 46: approved details (names, phone)", () => {
  it("the friend's names and the item name come from the approved details, not from ref_first / ref_last", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [a] = creates(w, BOARDS.alumni.id);
    expect(a!.args.name).toBe(`${D_FIRST} ${D_LAST}`);
    expect(w.fake.col(a!.args.id, "first_name")).toBe(D_FIRST);
    expect(w.fake.col(a!.args.id, "last_name")).toBe(D_LAST);
    expect(Object.keys(a!.args.values).sort()).toEqual(["email_main", "first_name", "last_name", "national_id", REFERRER_COL].sort());
    expect(educationCreates(w)).toHaveLength(0);
  });

  it("a phone in the details is written to mobile (the create path's phone rule)", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, phone: "054-555-1234" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [a] = creates(w, BOARDS.alumni.id);
    expect(Object.keys(a!.args.values).sort()).toEqual(
      ["email_main", "first_name", "last_name", "mobile", "national_id", REFERRER_COL].sort(),
    );
    expect(w.fake.col(a!.args.id, "mobile")).toBe("0545551234");
  });

  it("an invalid phone fails with the existing phone reason, nothing written", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, phone: "12ab" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_VALUE_INVALID_PHONE" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it.each([
    ["the column empty", null],
    ["blank text", "   "],
    ["not JSON", "first=נועה"],
    ["a JSON array", "[]"],
    ["first name empty", { v: 1, first: " ", last: D_LAST }],
    ["last name missing", { v: 1, first: D_FIRST }],
    ["an unknown version", { v: 2, first: D_FIRST, last: D_LAST }],
    ["a phone that is not text", { v: 1, first: D_FIRST, last: D_LAST, phone: 545551234 }],
    ["a department that is not one of the 17 or אחר", { v: 1, first: D_FIRST, last: D_LAST, department: "עיצוב שיער" }],
    ["אחר without the department name", { v: 1, first: D_FIRST, last: D_LAST, department: "אחר", departmentOther: " " }],
    ["a department with a year that is not 4 digits", { v: 1, first: D_FIRST, last: D_LAST, department: "עיצוב תעשייתי", year: "15" }],
  ])("approved details %s: REFERRAL_DETAILS_MISSING, nothing written", async (_n, details) => {
    const w = refWorld();
    const s = refSub(w, { details: details as Record<string, unknown> | string | null });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "REFERRAL_DETAILS_MISSING" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("נכשל");
  });

  it("details without the version key, and empty or null optional keys, are accepted", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { first: D_FIRST, last: D_LAST, phone: "", year: null, department: "", departmentOther: "" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(Object.keys(creates(w, BOARDS.alumni.id)[0]!.args.values)).not.toContain("mobile");
    expect(educationCreates(w)).toHaveLength(0);
  });
});

describe("spec 46: Education record only when a department is given", () => {
  it("a listed department and a year: one Shenkar Education record (faculty, department, end year) for the friend", async () => {
    const w = refWorld();
    const s = refSub(w, {
      friendId: "39337423",
      details: { v: 1, first: D_FIRST, last: D_LAST, year: "2015", department: "עיצוב תעשייתי" },
    });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [a] = creates(w, BOARDS.alumni.id);
    const [e] = educationCreates(w);
    expect(educationCreates(w)).toHaveLength(1);
    expect(e!.args.name).toBe(`${D_FIRST} ${D_LAST}`);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "department", "end_year", "faculty", "institution"]);
    expect(e!.args.values.alumni_id).toBe(FRIEND_ID); // the friend's ID as on the new Alumni record (9 digits)
    expect(a!.args.values.national_id).toBe(FRIEND_ID);
    expect(w.fake.col(e!.args.id, "institution")).toBe("שנקר. הנדסה. עיצוב. אמנות");
    expect(w.fake.col(e!.args.id, "faculty")).toBe("עיצוב");
    expect(w.fake.col(e!.args.id, "department")).toBe("עיצוב תעשייתי");
    expect(w.fake.col(e!.args.id, "end_year")).toBe("2015");
    expect(w.fake.col(s, "text_mm90g839")).toBe(a!.args.id); // still the Alumni record
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.targetMutations()).toHaveLength(2);
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(0);
  });

  it("a department without a year: no end_year", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, department: "הנדסת תוכנה" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(Object.keys(educationCreates(w)[0]!.args.values).sort()).toEqual(["alumni_id", "department", "faculty", "institution"]);
    expect(w.fake.col(educationCreates(w)[0]!.args.id, "faculty")).toBe("הנדסה");
  });

  it("אחר: department אחר and the typed name in degree_free, no faculty (REGISTRATION_DEPARTMENT_OTHER)", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, year: "2010", department: "אחר", departmentOther: "עיצוב שיער" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const [e] = educationCreates(w);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "degree_free", "department", "end_year", "institution"]);
    expect(w.fake.col(e!.args.id, "department")).toBe("אחר");
    expect(w.fake.col(e!.args.id, "degree_free")).toBe("עיצוב שיער");
    expect(w.fake.col(e!.args.id, "faculty")).toBeNull();
  });

  it("אחר with REGISTRATION_DEPARTMENT_OTHER=false: faculty אחר + degree_free, as the create path does", async () => {
    const w = refWorld();
    const exec = new Executor({
      api: w.fake,
      store: w.store,
      schema: new SchemaGuard(w.fake, 600_000, () => w.clock.t),
      log: silentLogger,
      convert: { phoneCountry: "IL" },
      registrationDepartmentOther: false,
    });
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, department: "אחר", departmentOther: "עיצוב שיער" } });
    expect(await exec.process(s)).toMatchObject({ status: "applied" });
    const [e] = educationCreates(w);
    expect(Object.keys(e!.args.values).sort()).toEqual(["alumni_id", "degree_free", "faculty", "institution"]);
    expect(w.fake.col(e!.args.id, "faculty")).toBe("אחר");
  });

  it("a year without a department: nothing is written for it (no Education record)", async () => {
    const w = refWorld();
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, year: "2015" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(educationCreates(w)).toHaveLength(0);
    expect(w.fake.targetMutations()).toHaveLength(1);
  });

  it("the department label missing on the Education board: fails before anything is created", async () => {
    const w = refWorld();
    const dep = w.fake.schemas[BOARDS.education.id]!.find((c) => c.id === "department")!;
    dep.labels = dep.labels!.filter((l) => l.label !== "עיצוב תעשייתי");
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, department: "עיצוב תעשייתי" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_VALUE_UNKNOWN_LABEL" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  const withDept = { v: 1, first: D_FIRST, last: D_LAST, year: "2015", department: "עיצוב תעשייתי" };

  it("lost answer on the Education create: reconciled, exactly one of each record; a repeat creates nothing", async () => {
    const w = refWorld();
    const s = refSub(w, { details: withDept });
    let once = true;
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === BOARDS.education.id && once) {
        once = false;
        throw lost();
      }
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(educationCreates(w)).toHaveLength(1);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    expect(w.fake.targetMutations()).toHaveLength(2);
  });

  it.each([
    ["the Alumni create", BOARDS.alumni.id],
    ["the Education create", BOARDS.education.id],
  ])("crash after %s (lease expired): the resume reconciles, one of each record", async (_n, board) => {
    const w = refWorld();
    const s = refSub(w, { details: withDept });
    w.fake.hooks.after = (kind, args) => {
      if (kind === "create" && args.boardId === board) throw new Error("process crashed");
    };
    expect(await w.exec.process(s)).toMatchObject({ status: "manual_review" });
    w.fake.hooks.after = undefined;
    w.store.db.prepare("UPDATE changes SET state='processing', lease_expires_at=0").run();
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(educationCreates(w)).toHaveLength(1);
    expect(w.fake.col(s, "text_mm90g839")).toBe(creates(w, BOARDS.alumni.id)[0]!.args.id);
    expect(sync(w, s)).toBe("בוצע");
  });

  it("local state lost after the apply: the Alumni record is adopted and the identical Education record too", async () => {
    const w = refWorld();
    const s = refSub(w, { details: withDept });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    setCol(w, s, "color_mm90k1tq", "נכשל");
    expect(await freshExecutor(w).process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(1);
    expect(educationCreates(w)).toHaveLength(1);
  });
});

describe("spec 46: schema and guards", () => {
  it.each([
    ["missing", undefined],
    ["not long_text", "text"],
  ])("the approved-details column %s: SCHEMA_DRIFT on an approval, nothing written", async (_n, type) => {
    const w = refWorld();
    const sub = w.fake.schemas[SUBITEM_BOARD_ID]!;
    w.fake.schemas[SUBITEM_BOARD_ID] = type ? sub.map((c) => (c.id === DETAILS_COL ? { ...c, type } : c)) : sub.filter((c) => c.id !== DETAILS_COL);
    const s = refSub(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "SCHEMA_DRIFT" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("a rejection does not read the approved details: the referrals item as before, even with the column bad or missing", async () => {
    const w = refWorld();
    w.fake.schemas[SUBITEM_BOARD_ID] = w.fake.schemas[SUBITEM_BOARD_ID]!.filter((c) => c.id !== DETAILS_COL);
    const s = refSub(w, { decision: "נדחה", details: "not json" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
    expect(creates(w, BOARDS.referrals.id)[0]!.args.name).toBe(`${FIRST} ${LAST}`);
    expect(w.fake.targetMutations()).toHaveLength(1);
  });

  it("switch off: details with a department are not read; the referrals item only, no graduate, no Education", async () => {
    const w = refWorld({ referralToAlumni: false });
    const s = refSub(w, { details: { v: 1, first: D_FIRST, last: D_LAST, phone: "0545551234", department: "עיצוב תעשייתי" } });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
    expect(creates(w, BOARDS.referrals.id)[0]!.args.name).toBe(`${FIRST} ${LAST}`);
    expect(w.fake.targetMutations()).toHaveLength(1);
  });
});

// ---- review 49 fixes (brief 46B-c) -------------------------------------------------------------------------------

/** An executor on the same monday and local state, with extra dependencies (sleep, switches). */
function execWith(w: World, extra: Record<string, unknown> = {}): Executor {
  return new Executor({
    api: w.fake,
    store: w.store,
    schema: new SchemaGuard(w.fake, 600_000, () => w.clock.t),
    log: silentLogger,
    convert: { phoneCountry: "IL" },
    ...extra,
  } as ConstructorParameters<typeof Executor>[0]);
}

/** Runs fn once, right after the job marks the subitem בתהליך: after its plan was built, before its last look. */
function duringJob(w: World, s: string, fn: () => void) {
  let once = true;
  w.fake.hooks.after = (kind, args) => {
    if (once && kind === "change" && args.itemId === s && args.values?.color_mm90k1tq?.label === "בתהליך") {
      once = false;
      fn();
    }
  };
}

describe("review 49 finding 1: values changed while the job ran (a retry during a slow job)", () => {
  it.each([
    ["the friend email", (w: World, s: string) => setCol(w, s, EMAIL_COL, "new.friend@example.com"), "email_main", "new.friend@example.com"],
    ["the friend ID", (w: World, s: string) => setCol(w, s, ID_COL, "111111118"), "national_id", "111111118"],
    ["the approved details", (w: World, s: string) => setDetails(w, s, { v: 1, first: D_FIRST, last: D_LAST }), "first_name", D_FIRST],
  ])("approval, %s changed: nothing created, the job ends deferred; the next run uses the new values", async (_n, change, col, want) => {
    const w = refWorld();
    const s = refSub(w);
    duringJob(w, s, () => change(w, s));
    await expect(w.exec.process(s)).rejects.toBeInstanceOf(DeferredError);
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).not.toBe("נכשל");
    w.fake.hooks.after = undefined;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    const a = creates(w, BOARDS.alumni.id);
    expect(a).toHaveLength(1);
    expect(w.fake.col(a[0]!.args.id, col)).toBe(want);
  });

  it("approval, values unchanged: applied at once (guard)", async () => {
    const w = refWorld();
    const s = refSub(w);
    duringJob(w, s, () => setCol(w, s, EMAIL_COL, FRIEND_EMAIL));
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
  });

  it("rejection, closed as בוגר קיים while the job ran: no referrals item; the next run writes nothing", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה" });
    duringJob(w, s, () => {
      w.fake.items.get(s)!.columns[CLOSURE_COL] = { type: "status", text: "בוגר קיים", value: { index: 1 } };
    });
    await expect(w.exec.process(s)).rejects.toBeInstanceOf(DeferredError);
    w.fake.hooks.after = undefined;
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(w.fake.targetMutations()).toHaveLength(0);
    expect(sync(w, s)).toBe("בוצע");
  });
});

describe("review 49 finding 2: lost answer and search lag on the referral creates", () => {
  /** sleep spy: the hidden records appear in the search after `appearAfter` waits. */
  function lagExec(w: World, appearAfter: number) {
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
      if (waits.length >= appearAfter) w.fake.hiddenFromSearch.clear();
    };
    return { exec: execWith(w, { sleep }), waits };
  }
  function loseAnswer(w: World, board: string) {
    let once = true;
    w.fake.hooks.after = (kind, args) => {
      if (once && kind === "create" && args.boardId === board) {
        once = false;
        throw lost();
      }
    };
  }
  const cases: Array<[string, string, Parameters<typeof refSub>[1]]> = [
    ["the Alumni create", BOARDS.alumni.id, {}],
    ["the Education create", BOARDS.education.id, { details: { v: 1, first: D_FIRST, last: D_LAST, department: "עיצוב תעשייתי" } }],
    ["the referrals item (rejection)", BOARDS.referrals.id, { decision: "נדחה" }],
  ];

  it.each(cases)("%s: the record shows up in the search later: adopted, exactly one", async (_n, board, over) => {
    const w = refWorld();
    w.fake.searchLag = true;
    const s = refSub(w, over);
    loseAnswer(w, board);
    const { exec, waits } = lagExec(w, 2);
    expect(await exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, board)).toHaveLength(1);
    expect(waits).toEqual([5_000, 10_000]);
    expect(await exec.process(s)).toMatchObject({ status: "skipped", reason: "applied" });
    expect(creates(w, board)).toHaveLength(1);
  });

  it.each(cases)("%s: never shows up: MUTATION_FAILED_NOT_APPLIED after about 2 minutes of searching", async (_n, board, over) => {
    const w = refWorld();
    w.fake.searchLag = true;
    const s = refSub(w, over);
    loseAnswer(w, board);
    const { exec, waits } = lagExec(w, 99);
    expect(await exec.process(s)).toMatchObject({ status: "failed", code: "MUTATION_FAILED_NOT_APPLIED" });
    expect(waits).toEqual([5_000, 10_000, 20_000, 30_000, 55_000]);
    expect(waits.reduce((a, b) => a + b, 0)).toBe(120_000);
  });

  it("the record found at once: no wait (guard)", async () => {
    const w = refWorld();
    const s = refSub(w);
    loseAnswer(w, BOARDS.alumni.id);
    const { exec, waits } = lagExec(w, 1);
    expect(await exec.process(s)).toMatchObject({ status: "applied" });
    expect(waits).toHaveLength(0);
  });
});

describe("review 49 finding 3: a digits-only ID that fails the check digit is not a passport", () => {
  it.each([
    ["9 digits, wrong check digit", "039337424"],
    ["8 digits, wrong check digit once padded", "39337424"],
    ["10 digits", "1234567890"],
  ])("%s: INVALID_NATIONAL_ID, nothing written", async (_n, id) => {
    const w = refWorld();
    const s = refSub(w, { friendId: id });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "INVALID_NATIONAL_ID" });
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("a passport with letters is still written exactly (guard)", async () => {
    const w = refWorld();
    const s = refSub(w, { friendId: "AB1234567" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.alumni.id)[0]!.args.values.national_id).toBe("AB1234567");
  });
});

describe("review 49 finding 5: attempts used up (MAX_ATTEMPTS_REASON)", () => {
  const MAX = "הגיע מספר הניסיונות המרבי. יש לטפל ידנית. [MAX_ATTEMPTS_REACHED]";
  const useUp = (w: World) => w.store.db.prepare("UPDATE changes SET attempts=5").run();

  it("approved referral: skipped as before, and now sync נכשל with the reason", async () => {
    const w = refWorld();
    const s = refSub(w, { details: null });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "REFERRAL_DETAILS_MISSING" });
    useUp(w);
    setCol(w, s, "color_mm90k1tq", "טרם בוצע");
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "max_attempts" });
    expect(sync(w, s)).toBe("נכשל");
    expect(reason(w, s)).toBe(MAX);
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("rejected referral: the reason is written too", async () => {
    const w = refWorld();
    w.fake.schemas[BOARDS.referrals.id] = w.fake.schemas[BOARDS.referrals.id]!.filter((c) => c.id !== "ref_phone");
    const s = refSub(w, { decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "SCHEMA_DRIFT" });
    useUp(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "max_attempts" });
    expect(reason(w, s)).toBe(MAX);
  });

  it("an ordinary change (career update) is covered too", async () => {
    const w = refWorld();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "job_title", newValue: "x", target: "999" });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed" });
    useUp(w);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped", reason: "max_attempts" });
    expect(sync(w, s)).toBe("נכשל");
    expect(reason(w, s)).toBe(MAX);
  });

  it("switch off: skipped with no write, as before (guard)", async () => {
    const w = refWorld();
    const s = refSub(w, { details: null });
    expect(await w.exec.process(s)).toMatchObject({ status: "failed", code: "REFERRAL_DETAILS_MISSING" });
    useUp(w);
    const n = w.fake.mutations.length;
    const before = reason(w, s);
    expect(await execWith(w, { maxAttemptsReason: false }).process(s)).toMatchObject({ status: "skipped", reason: "max_attempts" });
    expect(w.fake.mutations).toHaveLength(n);
    expect(reason(w, s)).toBe(before);
  });

  it("config: MAX_ATTEMPTS_REASON on by default, \"false\" turns it off", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).MAX_ATTEMPTS_REASON).toBe(true);
    expect(loadConfig({ ...base, MAX_ATTEMPTS_REASON: "false" }).MAX_ATTEMPTS_REASON).toBe(false);
  });
});

describe("REFERRAL_TO_ALUMNI off: previous behaviour exactly (guards)", () => {
  it("approval creates the referrals item; the new columns are not read, Alumni not written", async () => {
    const w = refWorld({ referralToAlumni: false });
    const s = refSub(w, { friendId: "", friendEmail: "" });
    expect(await w.exec.process(s)).toMatchObject({ status: "applied" });
    expect(creates(w, BOARDS.referrals.id)).toHaveLength(1);
    expect(creates(w, BOARDS.alumni.id)).toHaveLength(0);
    expect(creates(w, BOARDS.referrals.id)[0]!.args.values.handling_status).toBeUndefined();
  });

  it("rejection: the change job is ignored, the parent refresh marks it בוצע at once", async () => {
    const w = refWorld({ referralToAlumni: false });
    const s = refSub(w, { decision: "נדחה" });
    expect(await w.exec.process(s)).toMatchObject({ status: "ignored", reason: "not_approved" });
    await w.exec.refreshParentOfSubitem(s);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.targetMutations()).toHaveLength(0);
  });

  it("syncParentOnce without the option backfills a rejected referral as before", async () => {
    const w = refWorld();
    const s = refSub(w, { decision: "נדחה" });
    await syncParentOnce(w.fake, PARENT);
    expect(sync(w, s)).toBe("בוצע");
    expect(w.fake.col(PARENT, "alumni_id")).toBe(NID);
    expect(w.fake.items.get(PARENT)!.boardId).toBe(PARENT_BOARD_ID);
  });

  it("config: REFERRAL_TO_ALUMNI on by default, \"false\" turns it off, anything else is refused", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).REFERRAL_TO_ALUMNI).toBe(true);
    expect(loadConfig({ ...base, REFERRAL_TO_ALUMNI: "false" }).REFERRAL_TO_ALUMNI).toBe(false);
    expect(() => loadConfig({ ...base, REFERRAL_TO_ALUMNI: "maybe" })).toThrow();
  });
});
