/**
 * Centralized mapping of monday boards, columns and column types.
 * Column types here are the backend's declared contract; they are verified against the live
 * board schema before use (see monday/schema.ts), and a mismatch fails closed.
 */
import type { ColType } from "./convert";

export const PARENT_BOARD_ID = "5107220927";
export const SUBITEM_BOARD_ID = "5107603016";

export const PARENT_COLS = {
  reqType: "req_type",
  nationalId: "alumni_id",
  alumniName: "alumni_name",
  extReqId: "ext_req_id",
  application: "color_mm9085gm",
  reqStatus: "req_status", // reviewer's decision: NEVER written by this backend
  /** Unrecognized graduate's registration: the 9-digit ID the applicant entered (alumni_id is empty there). */
  idEntered: "id_entered",
} as const;

export const SUB_COLS = {
  decision: "color_mm90s5mz",
  targetBoard: "status",
  operation: "color_mm90ba0r",
  /**
   * Authoritative technical columns. The Hebrew display columns (text_mm90znvp / text_mm901sz0 /
   * text_mm909hnw) are human-readable only and are deliberately NOT referenced anywhere in this backend.
   */
  techField: "text_mm94m751",
  changeJson: "text_mm94nbav",
  changeId: "text_mm90t835",
  sync: "color_mm90k1tq",
  targetRecordId: "text_mm90g839",
  /** "סיבת דחייה": staff's rejection reason; this backend writes a failure reason there (FAILURE_REASON_WRITE). */
  failureReason: "text_mm903ne6",
} as const;

export const LABELS = {
  approved: "מאושר",
  rejected: "נדחה",
  pendingApproval: "ממתין לאישור",
  syncNotDone: "טרם בוצע",
  syncRunning: "בתהליך",
  syncDone: "בוצע",
  syncFailed: "נכשל",
  /** Parent application status labels (color_mm9085gm) as they exist on the live board. */
  appNotApplied: "טרם הוחל",
  appRunning: "בתהליך",
  appDone: "הושלם",
  /**
   * Parent label for "an approved change failed" (PARENT_STATUS_RULE_V2). New on the live column: the owner adds it. While it
   * is missing, בתהליך is written instead (parent_status_label_fallback).
   */
  appFailed: "נכשל",
  opCreate: "הוספה",
  opUpdate: "עדכון",
  opDelete: "מחיקה",
  reqExisting: "עדכון בוגר קיים",
  reqUnmatched: "בוגר שלא זוהה",
  unmatchedTarget: "בקשת זיהוי",
} as const;

/**
 * Refer-a-friend approval (REFERRAL_TO_ALUMNI, spec 45). Board column ids from the owner, not checked live; each is
 * checked against the live schema before use and a missing column or label fails the change (SCHEMA_DRIFT).
 */
export const REFERRAL_COLS = {
  /** Subitem "ת.ז. חבר/ה" (text): the friend's national ID, written by the approval app. */
  friendId: "text_mm9xcf6x",
  /** Subitem "דוא"ל חבר/ה" (text): the friend's email, written by the approval app (id confirmed by the owner). */
  friendEmail: "text_mm9xv78",
  /** Subitem "סגירת הפניה" (status): label CLOSURE_LABEL = the friend is already a graduate; nothing is written. */
  closure: "color_mm9xfgn1",
  /**
   * Subitem "פרטים מאושרים" (long_text, spec 46): the details the approval app approved, as JSON
   * {"v":1,"first","last","phone","year","department","departmentOther"}; read only on an approved referral.
   */
  approvedDetails: "long_text_mm9xtrbq",
  /** Alumni "ת.ז. בוגר מפנה" (text): the referrer's national ID, written only when a friend is created. */
  referrerId: "text_mm9xezb8",
  /** Referrals "סטטוס טיפול" (status): written only on a rejected referral's item, with NOT_GRADUATE_LABEL. */
  handlingStatus: "handling_status",
} as const;
export const REFERRAL_LABELS = {
  closure: "בוגר קיים",
  notGraduate: "אינו בוגר",
} as const;

export const NEW_RECORD_MARKER = "__new_record__";
export const GROUPED_MARKER = "__grouped_update__";
export const DELETE_MARKER = "__delete_record__";
export const OPT_OUT_MARKER = "__interest_opt_out__";
export const OPT_OUT_STATUS_LABEL = "לא מעוניין";

export type BoardKey = "alumni" | "education" | "career" | "referrals" | "community";

export interface BoardSpec {
  key: BoardKey;
  id: string;
  /** Label on the subitem `status` column. */
  targetLabel: string;
  /** Text column on the target board that holds the graduate's national ID. */
  ownerColumn: string;
  /** Columns a change may write, with their declared monday types. Identity columns are excluded. */
  writable: Record<string, ColType>;
  canCreate: boolean;
  canUpdate: boolean;
  /** Archive allowed for this board (the main Alumni record can never be archived). */
  canArchive: boolean;
  /** On create: at least one of these must be supplied (when non-empty). */
  requireAnyOf?: string[];
  /**
   * Explicit, column-specific portal-value → label mappings (exact string match, nothing else is mapped:
   * not null, not empty, not other casings). There is deliberately no generic boolean→status conversion.
   */
  labelAliases?: Record<string, Record<string, string>>;
  itemName(fields: Record<string, string>, alumniName: string): string;
}

const YES_NO = { true: "כן", false: "לא" };

const graduateName = (_f: Record<string, string>, n: string) => n || "בוגר";

export const BOARDS: Record<BoardKey, BoardSpec> = {
  alumni: {
    key: "alumni",
    id: "5107220847",
    targetLabel: "בוגרים",
    ownerColumn: "national_id",
    writable: {
      first_name: "text",
      last_name: "text",
      prev_last_name: "text",
      current_last_name: "text",
      gender: "status",
      birth_date: "date",
      mobile: "phone",
      email_main: "email",
      email_extra: "email",
      country: "country",
      city: "text",
      linkedin: "link",
      website: "link",
      wants_contact: "status",
      mailing_consent: "status",
      no_work_declared: "checkbox",
      /** "שם פרטי באנגלית" / "שם משפחה באנגלית" (optional English names, round 2). */
      text_mm9m9k96: "text",
      text_mm9md2ee: "text",
    },
    canCreate: false,
    canUpdate: true,
    canArchive: false, // never archive the main Alumni record
    labelAliases: { mailing_consent: YES_NO },
    itemName: graduateName,
  },
  education: {
    key: "education",
    id: "5107220873",
    targetLabel: "השכלה",
    ownerColumn: "alumni_id",
    writable: {
      other_institution: "text",
      institution: "dropdown",
      degree_type: "status",
      faculty: "dropdown",
      department: "dropdown",
      degree_free: "text",
      end_year: "numbers",
      ongoing: "status",
      expected_end_year: "numbers",
      end_year_hebrew: "text",
    },
    canCreate: true,
    canUpdate: true,
    canArchive: true,
    labelAliases: { ongoing: YES_NO },
    itemName: graduateName,
  },
  career: {
    key: "career",
    id: "5107220887",
    targetLabel: "תעסוקה",
    ownerColumn: "alumni_id",
    writable: {
      company: "text",
      job_title: "text",
      employment_type: "status",
      role_status: "status",
      start_year: "numbers",
      end_year: "numbers",
      work_country: "country",
      work_city: "text",
      cluster: "dropdown",
      domain: "dropdown",
      related_shenkar: "status",
    },
    canCreate: true,
    canUpdate: true,
    canArchive: true,
    requireAnyOf: ["company", "job_title"],
    itemName: graduateName,
  },
  referrals: {
    key: "referrals",
    id: "5107220900",
    targetLabel: "הפניות בוגרים",
    ownerColumn: "referrer_id",
    writable: {
      referrer_name: "text",
      ref_first: "text",
      ref_last: "text",
      ref_phone: "phone",
      ref_email: "email",
      est_grad_year: "numbers",
      est_department: "text",
      ref_source: "dropdown",
    },
    canCreate: true,
    canUpdate: false, // referrals are only ever created after approval
    canArchive: false,
    requireAnyOf: ["ref_first", "ref_last"],
    itemName: (f) => `${f.ref_first ?? ""} ${f.ref_last ?? ""}`.trim() || "הפניה",
  },
  community: {
    key: "community",
    id: "5107221003",
    targetLabel: "תחומי עניין",
    ownerColumn: "alumni_id",
    writable: {
      activity_type: "dropdown",
      interest_status: "status",
      update_date: "date",
      notes: "long_text",
    },
    canCreate: true,
    canUpdate: true,
    canArchive: true,
    requireAnyOf: ["activity_type"],
    itemName: graduateName,
  },
};

/**
 * Companies board (company-name suggestions): one item per company, item name = display name. Deliberately NOT in
 * BOARDS, the SchemaGuard checks or REQUIRED_CONTROL_LABELS: it is a best-effort side list that never blocks or fails
 * an approval. Empty id = the feature does nothing (COMPANY_BOARD_SYNC has no effect until the ids are filled in).
 */
export interface CompanyBoardSpec {
  id: string;
  keyColumn: string;
  sourceColumn: string;
}
export const COMPANIES: Readonly<CompanyBoardSpec> = {
  /** Board id ("חברות בוגרים"); empty = off. */
  id: "5109637404",
  /** Text column "מפתח השוואה" (companyKey of the name). */
  keyColumn: "text_mm9vm037",
  /** Text column "מקור" (written as text, so no label has to exist). */
  sourceColumn: "text_mm9v77x1",
};
export const COMPANY_SOURCE_PORTAL = "פורטל";

/**
 * Roles board (job-title suggestions, ROLE_BOARD_SYNC): same structure and rules as COMPANIES, one item per role, item
 * name = the role as written, key = roleKey of it. Also deliberately NOT in BOARDS, the SchemaGuard checks or the labels.
 */
export const ROLES: Readonly<CompanyBoardSpec> = {
  /** Board id ("תפקידי בוגרים"); empty = off. */
  id: "5109765930",
  /** Text column "מפתח השוואה" (roleKey of the name). */
  keyColumn: "text_mm9wb0kr",
  /** Text column "מקור" (written as text). */
  sourceColumn: "text_mm9w8zfh",
};
export const ROLE_SOURCE_PORTAL = "פורטל";

/**
 * REFERRAL_TO_ALUMNI: the Alumni columns an approved referral writes. A separate spec so the referrer column is never in
 * the Alumni "writable" list that portal changes use (a portal update can never change it).
 */
export const REFERRAL_ALUMNI_SPEC: BoardSpec = {
  ...BOARDS.alumni,
  writable: {
    first_name: "text",
    last_name: "text",
    mobile: "phone", // spec 46: only when the approved details give a phone
    email_main: "email",
    [REFERRAL_COLS.referrerId]: "text",
  },
};

/** REFERRAL_TO_ALUMNI: the referrals board as a rejected referral writes it: today's columns plus handling_status. */
export const REFERRAL_REJECT_SPEC: BoardSpec = {
  ...BOARDS.referrals,
  writable: { ...BOARDS.referrals.writable, [REFERRAL_COLS.handlingStatus]: "status" },
};

export const boardByLabel = (label: string): BoardSpec | undefined =>
  Object.values(BOARDS).find((b) => b.targetLabel === label);

export const boardById = (id: string): BoardSpec | undefined =>
  Object.values(BOARDS).find((b) => b.id === id);

/**
 * Control-column labels that must exist for changes to be applied. The parent application-status column is
 * deliberately NOT here: parent status is best-effort and must never block applying an approved change
 * (see parentStatus.ts, which adapts to the labels that exist on the live parent column).
 */
export const REQUIRED_CONTROL_LABELS: Array<{ boardId: string; column: string; labels: string[] }> = [
  { boardId: SUBITEM_BOARD_ID, column: SUB_COLS.decision, labels: [LABELS.approved] },
  {
    boardId: SUBITEM_BOARD_ID,
    column: SUB_COLS.sync,
    labels: [LABELS.syncRunning, LABELS.syncDone, LABELS.syncFailed],
  },
  { boardId: "5107221003", column: "interest_status", labels: [OPT_OUT_STATUS_LABEL] },
];
