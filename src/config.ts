import { z } from "zod";

const emptyToUndef = (v: unknown) => (v === "" ? undefined : v);

/** Boolean switch: unset or empty = on; "true"/"false" in any case; anything else is refused. */
const onByDefault = () =>
  z.preprocess(
    (v) => (v === undefined || v === "" ? undefined : String(v).trim().toLowerCase()),
    z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  );

const schema = z.object({
  MONDAY_API_TOKEN: z.string().min(10),
  MONDAY_API_VERSION: z.preprocess(emptyToUndef, z.string().default("2025-10")),
  /** Optional. When set, webhook requests must carry ?token=<value>. */
  WEBHOOK_TOKEN: z.preprocess(emptyToUndef, z.string().min(24, "WEBHOOK_TOKEN must be at least 24 characters").optional()),
  MONDAY_SIGNING_SECRET: z.preprocess(emptyToUndef, z.string().min(10).optional()),
  ADMIN_TOKEN: z.preprocess(emptyToUndef, z.string().min(24).optional()),
  DB_PATH: z.preprocess(emptyToUndef, z.string().default("./data/state.sqlite")),
  PORT: z.preprocess(emptyToUndef, z.coerce.number().int().min(1).max(65535).default(8080)),
  LEASE_SECONDS: z.preprocess(emptyToUndef, z.coerce.number().int().min(10).default(120)),
  MAX_ATTEMPTS: z.preprocess(emptyToUndef, z.coerce.number().int().min(1).default(5)),
  DEFAULT_PHONE_COUNTRY: z.preprocess(emptyToUndef, z.string().length(2).default("IL")),
  LOG_LEVEL: z.preprocess(emptyToUndef, z.enum(["debug", "info", "warn", "error"]).default("info")),
  /**
   * Switch, on by default: approving an unrecognized graduate's registration creates the Alumni and Education records.
   * "false" = previous behaviour exactly (registration left for manual review, old change-id pattern only).
   */
  REGISTRATION_APPLY: onByDefault(),
  /**
   * Switch, on by default (with REGISTRATION_APPLY): a registration whose ID is on exactly one active Alumni record with
   * no email at all writes the request's email into that record's email_main (no new graduate). "false" = previous
   * behaviour exactly (GRADUATE_ALREADY_EXISTS; a passport-like ID is INVALID_NATIONAL_ID).
   */
  REGISTRATION_LINK_EMPTY_EMAIL: onByDefault(),
  /** Switch, on by default: portal referral requests (CHG-REF-…) are applied. "false" = previous behaviour (ignored). */
  REFERRAL_APPLY: onByDefault(),
  /**
   * Switch, on by default: a failed (נכשל) or manual-review change gets a short Hebrew reason in the subitem's
   * "סיבת דחייה" column (text_mm903ne6), cleared again on success. "false" = nothing written there, as before.
   */
  FAILURE_REASON_WRITE: onByDefault(),
  /**
   * Switch, on by default: after an approved career change that set a company is applied, the company name is added to
   * the companies board (COMPANIES in mapping/boards.ts; nothing happens while its id is empty). "false" = as before.
   */
  COMPANY_BOARD_SYNC: onByDefault(),
  /**
   * Switch, on by default: after an approved career change that set a job title is applied, the title is added to the
   * roles board (ROLES in mapping/boards.ts; nothing happens while its id is empty). "false" = as before.
   */
  ROLE_BOARD_SYNC: onByDefault(),
  /**
   * Switch, on by default: a registration's department that is not in the list is written as department "אחר" with the
   * typed name in degree_free and no faculty. "false" = previous behaviour (faculty "אחר" + degree_free).
   */
  REGISTRATION_DEPARTMENT_OTHER: onByDefault(),
  /**
   * Switch, on by default: the request's apply status (parent color_mm9085gm) follows the new rule: an approved change
   * queued or running → בתהליך; else a failed one → נכשל (בתהליך while that label is missing on the column); else an
   * undecided change → טרם הוחל; else הושלם. A cleared decision also refreshes it (webhook). "false" = previous rule.
   */
  PARENT_STATUS_RULE_V2: onByDefault(),
  /**
   * Switch, on by default (with REGISTRATION_LINK_EMPTY_EMAIL): the link path also creates the Education record from the
   * request (as a new graduate's), unless the graduate already has an Education record at Shenkar. "false" = as before.
   */
  REGISTRATION_LINK_EDUCATION: onByDefault(),
  /**
   * Switch, on by default (with REGISTRATION_LINK_EMPTY_EMAIL): the link path writes the request's first_name, last_name
   * and mobile into the existing record, each only where the record's field is empty. "false" = as before (email only).
   */
  REGISTRATION_LINK_FILL_EMPTY: onByDefault(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const keys = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${keys}`);
  }
  return parsed.data;
}
