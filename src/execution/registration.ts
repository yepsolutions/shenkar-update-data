/**
 * Unrecognized graduate's registration (REGISTRATION_APPLY): ONE approval creates the graduate's Alumni record and one
 * Education record for it. This module builds the verified, side-effect-free plan; executor.ts runs it step by step.
 *
 * Duplicates: nothing is created when an active Alumni record already carries the ID (9-digit form or without leading
 * zeros), or any Alumni record carries the email in email_main / email_extra (exact, case-insensitive). Exception, so a
 * retry is safe even without the local state: the record whose id this backend already wrote into the subitem's
 * text_mm90g839 is this registration's own record and is adopted.
 * monday's search can lag seconds behind a new item, so the Alumni records created by registrations are also kept in a
 * local list (hashed ID and email → record id); each hit there is read directly and blocks while it is active.
 */
import { createHash } from "node:crypto";
import type { MItem, MondayApi } from "../domain";
import { ValidationError } from "../errors";
import { BOARDS, REFERRAL_ALUMNI_SPEC, REFERRAL_COLS, type BoardSpec } from "../mapping/boards";
import { comparableOfItem, hashComparable } from "../mapping/convert";
import {
  DEPARTMENT_OTHER,
  FACULTY_OTHER,
  SHENKAR_INSTITUTION,
  facultyOfDepartment,
  isPassportLikeId,
  isValidIsraeliId,
} from "../mapping/registration";
import type { ApprovedReferral, ChangeRequest, ReferralDetails, RegistrationFields } from "../validation/change";
import { convertField, verifyGraduate, type PlanDeps } from "./plan";

export interface CreateStep {
  boardId: string;
  name: string;
  values: Record<string, unknown>;
  ownerColumn: string;
  ownerValue: string;
  /** Records of this owner before the create (for reconciling a lost answer). */
  baselineIds: string[];
  /** column → hash of the comparable value (no plaintext at rest) */
  after: Record<string, string>;
  types: Record<string, string>;
  /** An identical active record of this owner already exists: adopt it instead of creating (Education only). */
  existingId?: string;
}

export interface RegistrationPlan {
  nationalId: string;
  /** Keys of the local registrations list and of the email lock (hashes; no plaintext at rest). */
  idKey: string;
  emailKey: string;
  /** This registration's own Alumni record (id in text_mm90g839, verified): the Alumni part is already done. */
  adoptedAlumniId?: string;
  alumni: CreateStep;
  education: CreateStep;
}

export type RegistrationStage = "alumni" | "education";

/** The persisted part of a create step: same shape as a create intent of plan.ts, so `reconcile` handles it. */
export function createIntentOf(s: CreateStep) {
  return {
    kind: "create" as const,
    boardId: s.boardId,
    ownerColumn: s.ownerColumn,
    ownerValue: s.ownerValue,
    baselineIds: s.baselineIds,
    after: s.after,
    types: s.types,
  };
}

/** Persisted before each mutation of a registration (ids, the national ID as for every create intent, and hashes). */
export function registrationIntent(plan: RegistrationPlan, stage: RegistrationStage, alumniId: string | null) {
  return {
    kind: "register" as const,
    stage,
    nationalId: plan.nationalId,
    alumniId,
    alumni: createIntentOf(plan.alumni),
    education: createIntentOf(plan.education),
  };
}
export type RegistrationIntent = ReturnType<typeof registrationIntent>;

export function isRegistrationIntent(v: unknown): v is RegistrationIntent {
  return !!v && typeof v === "object" && (v as { kind?: unknown }).kind === "register";
}

/** The ID as written by the portal (9 digits) and without leading zeros, as older records may hold it. */
export function idForms(nationalId: string): string[] {
  const stripped = nationalId.replace(/^0+/, "");
  return stripped && stripped !== nationalId ? [nationalId, stripped] : [nationalId];
}

const ownerText = (item: MItem, column: string) => (item.columns[column]?.text ?? "").trim();

/** Active Alumni records whose national_id is exactly one of the ID's forms (by default both Israeli forms). */
export async function findAlumniById(api: MondayApi, nationalId: string, forms = idForms(nationalId)): Promise<MItem[]> {
  const spec = BOARDS.alumni;
  const found = new Map<string, MItem>();
  for (const form of forms) {
    for (const i of await api.findItemsByColumn(spec.id, spec.ownerColumn, form)) {
      if (i.boardId === spec.id && i.state === "active" && forms.includes(ownerText(i, spec.ownerColumn))) found.set(i.id, i);
    }
  }
  return [...found.values()];
}

const normalizeEmail = (s: string) => s.trim().toLowerCase();

/** Hash keys for the local registrations list and the email lock: the 9-digit ID, the normalized email. */
const keyOf = (kind: "id" | "email", value: string) => createHash("sha256").update(`registration\u0000${kind}\u0000${value}`).digest("hex");
export const registrationIdKey = (nationalId: string) => keyOf("id", nationalId);
export const registrationEmailKey = (email: string) => keyOf("email", normalizeEmail(email));

/** Look-up in the local list of Alumni records created by registrations (Store.registeredRecords). */
export type RegisteredLookup = (idKey: string, emailKey: string) => { byId: string[]; byEmail: string[] };

/**
 * Of the record ids from the local list: those that still exist, are active and are on the Alumni board. Each is read
 * directly (no search, so no lag). A deleted or archived record is ignored.
 */
async function activeAlumniAmong(api: MondayApi, ids: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) {
    const item = await api.getItem(id);
    if (item && item.state === "active" && item.boardId === BOARDS.alumni.id) out.push(item.id);
  }
  return out;
}

function emailsOf(item: MItem, column: string): string[] {
  const col = item.columns[column];
  if (!col) return [];
  return [col.text ?? "", typeof col.value?.email === "string" ? col.value.email : ""].map(normalizeEmail).filter(Boolean);
}

/**
 * Alumni records whose email_main or email_extra is exactly this email (case-insensitive). Same approach as the
 * portal's login match (alumniEmailMatch.ts): a `contains_text` search per column, then an exact check of each result.
 */
export async function findAlumniByEmail(api: MondayApi, email: string): Promise<MItem[]> {
  const spec = BOARDS.alumni;
  const want = normalizeEmail(email);
  const found = new Map<string, MItem>();
  for (const column of ["email_main", "email_extra"]) {
    for (const i of await api.findItemsByText(spec.id, column, want)) {
      if (i.boardId !== spec.id) continue;
      if ([...emailsOf(i, "email_main"), ...emailsOf(i, "email_extra")].includes(want)) found.set(i.id, i);
    }
  }
  return [...found.values()];
}

/**
 * The Alumni record this backend created for this registration on an earlier attempt (its id is in text_mm90g839),
 * read directly (not via search, which may lag behind a new item). Anything inconsistent stops the change.
 */
async function ownAlumniRecord(api: MondayApi, req: ChangeRequest): Promise<string | undefined> {
  const id = req.targetRecordId;
  if (!id) return undefined;
  const item = await api.getItem(id);
  if (!item || item.state !== "active") throw new ValidationError("REGISTRATION_RECORD_NOT_ACTIVE");
  if (item.boardId !== BOARDS.alumni.id) throw new ValidationError("REGISTRATION_RECORD_WRONG_BOARD");
  if (!idForms(req.nationalId).includes(ownerText(item, BOARDS.alumni.ownerColumn)))
    throw new ValidationError("REGISTRATION_RECORD_MISMATCH");
  return item.id;
}

/**
 * Education values from the estimates, with the portal's department rule (educationUsesFreeDegree).
 * departmentOther (REGISTRATION_DEPARTMENT_OTHER, on unless exactly false): an unlisted department is written as
 * department "אחר" + the typed text in degree_free, faculty empty (never faculty "אחר"); no department at all writes
 * none of the three. false = previous behaviour: faculty "אחר" + degree_free.
 */
export function educationFields(f: RegistrationFields, departmentOther = true): Record<string, string> {
  const out: Record<string, string> = { institution: SHENKAR_INSTITUTION };
  const faculty = f.department_estimate ? facultyOfDepartment(f.department_estimate) : null;
  if (faculty && faculty !== FACULTY_OTHER) {
    out.faculty = faculty;
    out.department = f.department_estimate;
  } else if (departmentOther) {
    if (f.department_estimate) {
      out.department = DEPARTMENT_OTHER;
      out.degree_free = f.department_estimate;
    }
  } else {
    out.faculty = FACULTY_OTHER;
    if (f.department_estimate) out.degree_free = f.department_estimate;
  }
  if (/^\d{4}$/.test(f.graduation_year_estimate)) out.end_year = f.graduation_year_estimate;
  return out;
}

async function buildCreate(
  deps: PlanDeps,
  spec: BoardSpec,
  raw: Record<string, string>,
  ownerValue: string,
  name: string,
  adoptIdentical: boolean,
): Promise<CreateStep> {
  const values: Record<string, unknown> = {};
  const after: Record<string, string> = {};
  const types: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === "") continue; // optional value not supplied: the column stays empty
    const c = await convertField(deps, spec, k, v); // unknown label / bad value → ValidationError, before any write
    values[k] = c.monday;
    after[k] = hashComparable(k, c.comparable);
    types[k] = c.def.type;
  }
  values[spec.ownerColumn] = ownerValue;
  const owned = (await deps.api.findItemsByColumn(spec.id, spec.ownerColumn, ownerValue)).filter((i) => i.boardId === spec.id);
  const identical = adoptIdentical
    ? owned.filter(
        (i) =>
          i.state === "active" &&
          ownerText(i, spec.ownerColumn) === ownerValue &&
          Object.keys(after).every((c) => hashComparable(c, comparableOfItem(types[c]!, i.columns[c])) === after[c]),
      )
    : [];
  return {
    boardId: spec.id,
    name: spec.itemName({}, name),
    values,
    ownerColumn: spec.ownerColumn,
    ownerValue,
    baselineIds: owned.map((i) => i.id),
    after,
    types,
    existingId: identical[0]?.id,
  };
}

export async function buildRegistrationPlan(
  req: ChangeRequest,
  deps: PlanDeps & { registrationDepartmentOther?: boolean },
  registered?: RegisteredLookup,
): Promise<RegistrationPlan> {
  if (req.op !== "register") throw new ValidationError("NOT_A_REGISTRATION");
  const alumni = BOARDS.alumni;
  const education = BOARDS.education;
  await deps.schema.assertOwnerColumn(alumni);
  await deps.schema.assertOwnerColumn(education);
  const f = req.fields;
  const name = req.alumniName || `${f.first_name} ${f.last_name}`;

  // Every value of both records is converted first: a bad value or a missing label fails before anything is created.
  const alumniStep = await buildCreate(
    deps,
    alumni,
    { first_name: f.first_name, last_name: f.last_name, mobile: f.mobile, email_main: f.email_main },
    req.nationalId,
    name,
    false,
  );
  const educationStep = await buildCreate(
    deps,
    education,
    educationFields(f, deps.registrationDepartmentOther !== false),
    req.nationalId,
    name,
    true,
  );

  const own = await ownAlumniRecord(deps.api, req);
  const idKey = registrationIdKey(req.nationalId);
  const emailKey = registrationEmailKey(f.email_main);
  const local = registered?.(idKey, emailKey) ?? { byId: [], byEmail: [] };
  const others = (ids: string[]) => ids.filter((id) => id !== own);

  if ((await findAlumniById(deps.api, req.nationalId)).some((i) => i.id !== own))
    throw new ValidationError("GRADUATE_ALREADY_EXISTS");
  if ((await activeAlumniAmong(deps.api, others(local.byId))).length) throw new ValidationError("GRADUATE_ALREADY_EXISTS");
  if ((await findAlumniByEmail(deps.api, f.email_main)).some((i) => i.id !== own)) throw new ValidationError("EMAIL_IN_USE");
  if ((await activeAlumniAmong(deps.api, others(local.byEmail))).length) throw new ValidationError("EMAIL_IN_USE");

  return {
    nationalId: req.nationalId,
    idKey,
    emailKey,
    adoptedAlumniId: own,
    alumni: alumniStep,
    education: educationStep,
  };
}

// ---- record without an email: link the request's email to it (REGISTRATION_LINK_EMPTY_EMAIL) ---------------------
// The portal sends a person whose record (found by the ID at sign-in) has no email at all to the registration form. On
// approval no graduate is created: the request's email (the sign-in email) is written into that record's email_main.

export interface EmailLinkPlan {
  nationalId: string;
  /** The forms the record's national_id may have: both Israeli forms, or the passport-like text exactly. */
  forms: string[];
  /** Keys of the local registrations list (hashes; no plaintext at rest). */
  idKey: string;
  emailKey: string;
  /** The Alumni record that gets the email. */
  alumniId: string;
  /** email_main as monday takes it. */
  value: unknown;
  /** The record's main email is already this one (a repeat, or a run resumed after the write): nothing to write. */
  done: boolean;
  /** The record as found by the check (in memory only; for REGISTRATION_LINK_FILL_EMPTY / REGISTRATION_LINK_EDUCATION). */
  record: MItem;
}

/** The forms of a registration's ID on the board: both Israeli forms, or a passport-like value exactly. */
export function linkIdForms(nationalId: string): string[] {
  return isValidIsraeliId(nationalId) ? idForms(nationalId) : [nationalId];
}

/** The record's emails against the request's: already its main email, no email at all, or another email. */
export function linkState(item: MItem, email: string): "linked" | "empty" | "other" {
  const want = normalizeEmail(email);
  const main = emailsOf(item, "email_main");
  if (main.includes(want)) return "linked";
  return main.length || emailsOf(item, "email_extra").length ? "other" : "empty";
}

/**
 * Checked before today's duplicate rules. A link when the request's ID is on exactly ONE active Alumni record whose main
 * and extra email are both empty (or whose main email is already this one), and the email is on no other active record
 * (search, and the local list of records registrations wrote; otherwise EMAIL_IN_USE). null = not a link: today's
 * registration rules apply. A request with its own record (text_mm90g839, from an earlier create) is never a link. A
 * passport-like ID can only link; otherwise it fails as before (INVALID_NATIONAL_ID), or with GRADUATE_ALREADY_EXISTS
 * when records carry it.
 */
export async function buildEmailLinkPlan(
  req: ChangeRequest,
  deps: PlanDeps,
  registered?: RegisteredLookup,
): Promise<EmailLinkPlan | null> {
  if (req.op !== "register") throw new ValidationError("NOT_A_REGISTRATION");
  const israeli = isValidIsraeliId(req.nationalId);
  const notALink = (found: number): null => {
    if (israeli) return null;
    throw new ValidationError(found ? "GRADUATE_ALREADY_EXISTS" : "INVALID_NATIONAL_ID");
  };
  if (req.targetRecordId) return notALink(0);
  const alumni = BOARDS.alumni;
  await deps.schema.assertOwnerColumn(alumni);
  const forms = linkIdForms(req.nationalId);
  const records = await findAlumniById(deps.api, req.nationalId, forms);
  if (records.length !== 1) return notALink(records.length);
  const record = records[0]!;
  const state = linkState(record, req.fields.email_main);
  if (state === "other") return notALink(1);
  // Converted before anything is written: a bad email fails here.
  const { monday } = await convertField(deps, alumni, "email_main", req.fields.email_main);
  const idKey = registrationIdKey(req.nationalId);
  const emailKey = registrationEmailKey(req.fields.email_main);
  const base = { nationalId: req.nationalId, forms, idKey, emailKey, alumniId: record.id, value: monday, record };
  if (state === "linked") return { ...base, done: true };
  const local = registered?.(idKey, emailKey) ?? { byId: [], byEmail: [] };
  if ((await findAlumniByEmail(deps.api, req.fields.email_main)).some((i) => i.id !== record.id && i.state === "active"))
    throw new ValidationError("EMAIL_IN_USE");
  if ((await activeAlumniAmong(deps.api, local.byEmail.filter((id) => id !== record.id))).length)
    throw new ValidationError("EMAIL_IN_USE");
  return { ...base, done: false };
}

/** Persisted before the email write: ids, the ID (as every intent holds it) and a hash of the email, never the email. */
export function emailLinkIntent(plan: EmailLinkPlan) {
  return { kind: "link_email" as const, nationalId: plan.nationalId, alumniId: plan.alumniId, emailKey: plan.emailKey };
}
/**
 * The same intent, recorded again before each later step of the link path: "fill" (REGISTRATION_LINK_FILL_EMPTY) and
 * "education" (REGISTRATION_LINK_EDUCATION, with the create intent so a lost answer or a crash is reconciled as in the
 * create path). Ids and hashes only.
 */
export type EmailLinkIntent = ReturnType<typeof emailLinkIntent> & {
  stage?: "fill" | "education";
  education?: ReturnType<typeof createIntentOf>;
};

// ---- link path extras: Education record and empty fields (REGISTRATION_LINK_EDUCATION, REGISTRATION_LINK_FILL_EMPTY) ----

/** The Alumni columns the create path writes from the request, apart from email_main (which keeps its own logic). */
export const LINK_FILL_COLUMNS = ["first_name", "last_name", "mobile"] as const;

export interface LinkFillValue {
  monday: unknown;
  comparable: string;
  type: string;
}

export interface LinkExtrasPlan {
  /** Converted request values for the record's fields that were empty at the check (written only if still empty). */
  fill?: Record<string, LinkFillValue>;
  /** The Education record to create, linked to the record's ID as stored on it. */
  education?: CreateStep;
  /** Why no Education record is created although the switch is on. */
  educationSkipped?: "existing" | "no_data";
}

const isEmptyColumn = (item: MItem, column: string, type: string) => comparableOfItem(type, item.columns[column]) === "";

/** The record's fields to fill: those the create path writes, the request supplies, and the record has empty. */
export function linkFillValues(record: MItem, fill: Record<string, LinkFillValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [column, v] of Object.entries(fill)) if (isEmptyColumn(record, column, v.type)) out[column] = v.monday;
  return out;
}

/** Active Education records of these ID forms whose institution (dropdown) includes the Shenkar label. */
async function hasShenkarEducation(api: MondayApi, forms: string[]): Promise<boolean> {
  const spec = BOARDS.education;
  for (const form of forms) {
    for (const i of await api.findItemsByColumn(spec.id, spec.ownerColumn, form)) {
      if (i.boardId !== spec.id || i.state !== "active" || !forms.includes(ownerText(i, spec.ownerColumn))) continue;
      const labels = (i.columns.institution?.text ?? "").split(",").map((l) => l.trim());
      if (labels.includes(SHENKAR_INSTITUTION)) return true;
    }
  }
  return false;
}

/**
 * Built after the link check, before anything is written, only for the switches that are on (both off: no monday call).
 * - fill: each of LINK_FILL_COLUMNS that the request supplies and the record has empty, converted as the create path
 *   converts it (a bad value fails here, before any write; a value that would not be written is not checked).
 * - education: the create path's Education values (educationFields, same department rule), owner = the ID as the record
 *   stores it (the form the graduate's other records use). None when the request has no education data (only the
 *   institution would be written) or when the graduate already has an active Education record at Shenkar (any ID form).
 */
export async function buildLinkExtras(
  req: ChangeRequest,
  deps: PlanDeps & { registrationDepartmentOther?: boolean },
  plan: EmailLinkPlan,
  on: { education: boolean; fill: boolean },
): Promise<LinkExtrasPlan> {
  if (req.op !== "register") throw new ValidationError("NOT_A_REGISTRATION");
  const out: LinkExtrasPlan = {};
  const f = req.fields;
  if (on.fill) {
    const fill: Record<string, LinkFillValue> = {};
    for (const column of LINK_FILL_COLUMNS) {
      const raw = f[column];
      if (!raw) continue;
      const def = await deps.schema.writableColumn(BOARDS.alumni, column);
      if (!isEmptyColumn(plan.record, column, def.type)) continue;
      const c = await convertField(deps, BOARDS.alumni, column, raw);
      fill[column] = { monday: c.monday, comparable: c.comparable, type: c.def.type };
    }
    out.fill = fill;
  }
  if (on.education) {
    const education = BOARDS.education;
    const values = educationFields(f, deps.registrationDepartmentOther !== false);
    if (Object.keys(values).every((k) => k === "institution")) {
      out.educationSkipped = "no_data";
    } else {
      await deps.schema.assertOwnerColumn(education);
      if (await hasShenkarEducation(deps.api, plan.forms)) {
        out.educationSkipped = "existing";
      } else {
        const name = req.alumniName || `${f.first_name} ${f.last_name}`;
        const owner = ownerText(plan.record, BOARDS.alumni.ownerColumn);
        const step = await buildCreate(deps, education, values, owner, name, true);
        // An identical record is a Shenkar one, so it was found above; kept as a second guard.
        if (step.existingId) out.educationSkipped = "existing";
        else out.education = step;
      }
    }
  }
  return out;
}

export function isEmailLinkIntent(v: unknown): v is EmailLinkIntent {
  return !!v && typeof v === "object" && (v as { kind?: unknown }).kind === "link_email";
}

// ---- refer a friend: an approved referral creates the friend as a new graduate (REFERRAL_TO_ALUMNI) ---------------
// The same safety as a registration's Alumni record: ID check (both Israeli forms, or the passport-like text exactly),
// email check (email_main / email_extra and the local registrations list), crash-safe create reconciled from monday, and
// adoption of the record whose id this backend already wrote into the subitem's text_mm90g839. No email-link path.
// Spec 46: names, phone and education come from the approved details (subitem long_text_mm9xtrbq), never from the
// referrer; the item is named after the FRIEND. An Education record only when a department is given, built exactly as
// the registration create path builds it (educationFields, the department rule, an identical record adopted).

/**
 * The friend's ID as the approval app wrote it: a valid Israeli ID in its 9-digit form (a shorter digits-only form that
 * is valid once padded with leading zeros is padded), or a passport-like value with at least one letter, exactly.
 * A value of digits only that fails the Israeli check (a typo, or more than 9 digits) is never taken as a passport
 * (review 49 finding 3). Anything else: INVALID_NATIONAL_ID.
 */
export function referralFriendId(raw: string): string {
  const v = raw.trim();
  if (/^\d+$/.test(v)) {
    if (v.length <= 9 && isValidIsraeliId(v.padStart(9, "0"))) return v.padStart(9, "0");
    throw new ValidationError("INVALID_NATIONAL_ID");
  }
  if (isPassportLikeId(v)) return v; // here it has at least one letter
  throw new ValidationError("INVALID_NATIONAL_ID");
}

export interface ReferralPlan {
  /** The friend's ID as written on the new record (9-digit Israeli form, or the passport-like text). */
  nationalId: string;
  idKey: string;
  emailKey: string;
  /** This referral's own Alumni record (id in text_mm90g839, verified): already created, adopted. */
  adoptedAlumniId?: string;
  alumni: CreateStep;
  /** Spec 46: the Education record, only when the approved details give a department (existingId = adopt, no create). */
  education?: CreateStep;
}

/**
 * Persisted before each step: the create intents (ids, the ID, hashes) and the local-list keys (hashes). stage "alumni"
 * before the Alumni create, "education" (with alumniId) before the Education create, as registrationIntent does. Without
 * an Education step only the stage "alumni" is recorded (an intent without a stage is read the same way).
 */
export function referralIntent(plan: ReferralPlan, stage: "alumni" | "education" = "alumni", alumniId: string | null = null) {
  return {
    kind: "referral_alumni" as const,
    stage,
    alumniId,
    nationalId: plan.nationalId,
    idKey: plan.idKey,
    emailKey: plan.emailKey,
    alumni: createIntentOf(plan.alumni),
    education: plan.education ? createIntentOf(plan.education) : undefined, // left out of the stored JSON when none
  };
}
export type ReferralIntent = ReturnType<typeof referralIntent>;

export function isReferralIntent(v: unknown): v is ReferralIntent {
  return !!v && typeof v === "object" && (v as { kind?: unknown }).kind === "referral_alumni";
}

/** The record named in text_mm90g839 from an earlier attempt of this referral, read directly; inconsistent stops it. */
async function ownReferralRecord(api: MondayApi, id: string | undefined, forms: string[]): Promise<string | undefined> {
  if (!id) return undefined;
  const item = await api.getItem(id);
  if (!item || item.state !== "active") throw new ValidationError("REGISTRATION_RECORD_NOT_ACTIVE");
  if (item.boardId !== BOARDS.alumni.id) throw new ValidationError("REGISTRATION_RECORD_WRONG_BOARD");
  if (!forms.includes(ownerText(item, BOARDS.alumni.ownerColumn))) throw new ValidationError("REGISTRATION_RECORD_MISMATCH");
  return item.id;
}

/**
 * The Education values of an approved referral: the registration create path's educationFields with the approved
 * department ("אחר" → the typed name, handled by the department rule) and year. null = no department: no record.
 */
export function referralEducationFields(d: ApprovedReferral, departmentOther = true): Record<string, string> | null {
  if (!d.department) return null;
  const f: RegistrationFields = {
    first_name: d.first,
    last_name: d.last,
    mobile: d.phone,
    email_main: "",
    department_estimate: d.department === DEPARTMENT_OTHER ? d.departmentOther : d.department,
    graduation_year_estimate: d.year,
  };
  return educationFields(f, departmentOther);
}

/**
 * Verified, side-effect-free plan for an approved referral. req = the parsed referral (a create on the referrals board;
 * req.nationalId = the referrer's ID from the parent). Alumni values: national_id, first_name, last_name (from the
 * approved details), email_main, the referrer's ID in text_mm9xezb8, and mobile when the details give a phone; nothing
 * else. Education (spec 46): only when the details give a department.
 */
export async function buildReferralPlan(
  req: ChangeRequest,
  deps: PlanDeps & { registrationDepartmentOther?: boolean },
  details: ReferralDetails,
  registered?: RegisteredLookup,
): Promise<ReferralPlan> {
  if (req.op !== "create" || req.board.key !== "referrals") throw new ValidationError("NOT_A_REFERRAL");
  const approved = details.approved;
  if (!details.friendId || !details.friendEmail || !approved) throw new ValidationError("REFERRAL_DETAILS_MISSING");
  const spec = REFERRAL_ALUMNI_SPEC;
  await deps.schema.assertOwnerColumn(spec);
  const nationalId = referralFriendId(details.friendId);
  const { first, last } = approved; // never empty (parseApprovedDetails)
  const name = `${first} ${last}`;
  // The referrer: exactly one active graduate whose national_id text equals the parent's ID (exact string), as today's
  // referral plan requires. The referrer column gets that record's own national_id text (the View matches it exactly).
  const referrer = await verifyGraduate(deps.api, req.nationalId);
  const referrerId = ownerText(referrer, BOARDS.alumni.ownerColumn);

  // Every value of both records is converted first: a bad email or phone, a missing column or label fails before
  // anything is searched or created. An empty phone is not written (buildCreate skips empty values).
  const alumni = await buildCreate(
    deps,
    spec,
    {
      first_name: first,
      last_name: last,
      mobile: approved.phone,
      email_main: details.friendEmail,
      [REFERRAL_COLS.referrerId]: referrerId,
    },
    nationalId,
    name,
    false,
  );
  const educationValues = referralEducationFields(approved, deps.registrationDepartmentOther !== false);
  let education: CreateStep | undefined;
  if (educationValues) {
    await deps.schema.assertOwnerColumn(BOARDS.education);
    // Owner = the friend's ID as written on the new Alumni record; an identical active record is adopted, not created.
    education = await buildCreate(deps, BOARDS.education, educationValues, nationalId, name, true);
  }

  const forms = linkIdForms(nationalId);
  const own = await ownReferralRecord(deps.api, details.targetRecordId, forms);
  const idKey = registrationIdKey(nationalId);
  const emailKey = registrationEmailKey(details.friendEmail);
  const local = registered?.(idKey, emailKey) ?? { byId: [], byEmail: [] };
  const others = (ids: string[]) => ids.filter((id) => id !== own);

  if ((await findAlumniById(deps.api, nationalId, forms)).some((i) => i.id !== own))
    throw new ValidationError("GRADUATE_ALREADY_EXISTS");
  if ((await activeAlumniAmong(deps.api, others(local.byId))).length) throw new ValidationError("GRADUATE_ALREADY_EXISTS");
  if ((await findAlumniByEmail(deps.api, details.friendEmail)).some((i) => i.id !== own)) throw new ValidationError("EMAIL_IN_USE");
  if ((await activeAlumniAmong(deps.api, others(local.byEmail))).length) throw new ValidationError("EMAIL_IN_USE");

  return { nationalId, idKey, emailKey, adoptedAlumniId: own, alumni, education };
}
