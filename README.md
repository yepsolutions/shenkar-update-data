# Shenkar Alumni — Approval Backend

Standalone Node.js/TypeScript/Express service. When a reviewer sets an approval subitem (board `5107603016`,
column `color_mm90s5mz`) to `מאושר`, it applies that change to the target alumni board in monday.com.
Independent of the Alumni Portal and its SQLite database. Spec: `approval-subitem-contract.md` (portal repo, `reference/`).

## How it works

```
monday ──webhook──▶ POST /handle-approval ──▶ durable job queue (SQLite) ──▶ worker ──▶ executor ──▶ monday GraphQL
        (challenge echoed first)   200 immediately        │                              │
                                                          └── per-change state machine (CHG-… idempotency key, lease, intent, reconcile)
```

* `src/webhook` – challenge handshake (first), auth (`?token=` or monday JWT), filtering, durable enqueue.
* `src/monday` – GraphQL client (reads retried; **mutations never blindly retried**) and `SchemaGuard` (verifies declared column types / labels against the live board; fails closed with `SCHEMA_DRIFT`).
* `src/mapping` – **central** board / column / type mapping (`boards.ts`) and value conversion per column type (`convert.ts`).
* `src/validation` – parses subitem + parent into a typed change from the **technical columns only** (see below).
* `src/execution` – `plan.ts` (safety checks, reconcile), `executor.ts` (state machine), `parentStatus.ts`, `worker.ts`.
* `src/store` – SQLite (WAL, `synchronous=FULL`) for change records, leases and the job queue.

### Safety rules (enforced in `plan.ts`/`executor.ts`)
1. Subitem re-fetched and re-checked as approved (also right before the mutation).
2. Target exists on the expected board and is active.
3. Graduate: exactly one Alumni item with `national_id` equal to the parent's `alumni_id` (exact string); the target's owner column (`alumni_id`, `referrer_id`, `national_id`) must equal it exactly (leading zeros preserved, never numeric).
4. Column must be in the board's writable allow-list (identity/system columns excluded), its live type must match, labels must exist (no label auto-creation).
5. **Last executed approval wins.** `existingValue` / `existingFields` are historical information, never preconditions: a changed current value does not reject an approved change. Instead, changes touching the same graduate on the same board run strictly one at a time (durable per-target lock in SQLite; a busy change is deferred and retried, not failed).
6. Ambiguity (duplicate graduate, missing owner, wrong board…) ⇒ stop.
* Delete = `archive_item` only, on Education/Career/Community; **never** the Alumni board, never Referrals. Unmatched-graduate requests are left for manual review with no writes (other than the staff reason, see "Failure reason"), except an unrecognized graduate's registration when `REGISTRATION_APPLY` is on (see below).

### Idempotency / crash handling
Key = `CHG-REQ-…-NNN` (with `REGISTRATION_APPLY` on also `CHG-REQ-U-<14 hex>-NNN` for registrations; with
`REFERRAL_APPLY` on also `CHG-REF-<14 hex>-NNN` for the portal's referrals; other ids are ignored). Per change: `processing(validating → mutating → mutated) → applied | failed | manual_review`.
The plan (ids + hashes of values, no plaintext) is persisted **before** the mutation. After a crash or an ambiguous
response the executor **reconciles from monday's state** (update: value equals before/after; archive: item state;
create: new item for that graduate not in the pre-mutation baseline whose fields match) and only re-mutates when the
mutation is verifiably absent. Anything unverifiable ⇒ `manual_review` (never auto-retried). A lease (default 120 s) prevents concurrent processing; expired leases are recovered by the worker.

## Structured change data (technical columns)

Approval subitems carry two authoritative technical columns written by the portal. The Hebrew display columns
(`text_mm90znvp`, `text_mm901sz0`, `text_mm909hnw`) are for reviewers only and are **never read** by this backend;
missing/invalid technical data fails safely (`TECHNICAL_DATA_MISSING`, `INVALID_PAYLOAD`, …) with no fallback.

| Column | Meaning |
|---|---|
| `text_mm94m751` | technical field id |
| `text_mm94nbav` | `schemaVersion: 1` JSON |

| Technical id | JSON | Effect |
|---|---|---|
| a monday column id, e.g. `job_title` | `operation:"update"`, `fieldColumnId` (= technical id), `newValue` (`existingValue` optional, historical) | single-field update, target = `text_mm90g839` |
| `__new_record__` | `operation:"create"`, `fields{columnId:value}` | create (owner column set from the verified parent) |
| `__grouped_update__` | `fields` (`existingFields` optional, historical) | every field validated first, then ONE mutation |
| `__delete_record__` | `operation:"delete"`, `targetRecordId` | **archive** only (Education/Career/Community), strict ownership + board checks |
| `__interest_opt_out__` | `operation:"special"`, `specialOperation:"interest_opt_out"` | see below |

The `סוג פעולה` label must agree with the JSON operation (`עדכון`/`הוספה`/`מחיקה`); for `__interest_opt_out__` it must be exactly `עדכון`; a target id present in both JSON and
`text_mm90g839` must be identical. Explicit, column-specific alias maps in `src/mapping/boards.ts` (exact match only; null, empty and other values are rejected; no generic boolean→status conversion): `mailing_consent` (Alumni) and `ongoing` (Education): `true`/`"true"` → `כן`, `false`/`"false"` → `לא`.

### Community interest opt-out
On approval: identify the graduate from the verified parent → re-fetch the graduate's records on board `5107221003` →
keep only records whose `alumni_id` equals the national ID **exactly** → set `interest_status` = `לא מעוניין` on those not already
there. Other graduates' records, look-alikes and ownerless records are never modified; ids in the request are ignored; nothing is
ever archived or deleted. If there is nothing to change (no records, or all already opted out) no source-board write is made and the
change is still marked `בוצע`. Each record is re-verified right before its write. The operation is idempotent and resumable: the
target list is persisted before the first write; after a partial failure or crash the retry only writes records still pending.
The same last-executed-wins rule applies (records are re-fetched at execution time). Ordinary `interest_status` updates from the portal remain regular single-field updates.

## Unrecognized graduate's registration (`REGISTRATION_APPLY`, on by default)
The portal sends a graduate it could not identify as a request with parent `req_type` = `בוגר שלא זוהה`, the ID in
`id_entered` (`alumni_id` empty), `ext_req_id` = `REQ-U-<14 hex>`, and one subitem: operation `הוספה`, target label empty
(or `בקשת זיהוי` once that label exists), `text_mm94m751` = `__new_record__`, JSON `fields` = `first_name`, `last_name`,
`mobile`, `email_main`, `department_estimate`, `graduation_year_estimate`, `note`, `id_entered`. Only exactly this shape
is a registration; anything else under that request type stays `UNMATCHED_GRADUATE` (manual review, no writes except the staff reason).

One approval of that subitem (code in `src/execution/registration.ts`, executor steps in `executor.ts`):
1. Checks: `id_entered` is 9 digits with a valid check digit (the portal's rule) and equals the JSON's `id_entered`;
   first name, last name and email are present; every value converts and every label exists (nothing is created otherwise).
2. Duplicates: an **active** Alumni record with the ID (9-digit form or without leading zeros) ⇒ `GRADUATE_ALREADY_EXISTS`;
   any Alumni record with the email in `email_main` or `email_extra` (exact, case-insensitive; `contains_text` search then an
   exact check, as the portal's login match) ⇒ `EMAIL_IN_USE`. Sync `נכשל`, nothing created. Exception: the record whose
   id is already in the subitem's `text_mm90g839` is this registration's own record and is adopted (read directly, not searched).
   Only active records count; archived ones never block. Because monday's search can lag seconds behind a new item, every
   Alumni record a registration creates or adopts is also kept in a local SQLite table (hashes of the 9-digit ID and of the
   normalized email → record id). Each hit there is read directly: active on the Alumni board ⇒ the same two failures;
   deleted or archived ⇒ ignored. A registration also locks its email (hashed) besides the ID. The table is lost with the
   local state; that only reopens the seconds-long window.
   If a search answers without the board or page, the change fails (`MONDAY_SEARCH_INCOMPLETE`, nothing created; during
   a reconcile it goes to manual review) instead of reading it as "no match".
3. Alumni record (board `5107220847`): name = parent `alumni_name`; `national_id`, `first_name`, `last_name`, `mobile`,
   `email_main`. Nothing else. Its id is recorded in SQLite and then written to `text_mm90g839` right away.
4. Education record (board `5107220873`): `alumni_id` = the ID, `institution` = `שנקר. הנדסה. עיצוב. אמנות`; a listed
   Shenkar department ⇒ its `faculty` and `department` (list copied from the portal's `taxonomies.json` into
   `src/mapping/registration.ts`); otherwise `department` = `אחר` (the label must exist on the board, else the change
   fails before anything is created), the typed text in `degree_free` and no `faculty` (`REGISTRATION_DEPARTMENT_OTHER`,
   on by default; `false` = the previous rule: `faculty` = `אחר` and the typed text in `degree_free`); `end_year` only for
   a 4-digit year; `degree_type` empty. An identical active record of that ID is adopted instead of created.
5. Parent `alumni_id` = the ID (`req_type` unchanged), then sync `בוצע` and `text_mm90g839` = the Alumni record id.

If the Alumni record was created and the Education write failed, the subitem shows `נכשל`; approving it again adopts the
Alumni record (step 2's exception) and creates only the Education record. A lost monday answer or a crash is reconciled as
for ordinary creates. `REGISTRATION_APPLY=false` restores the previous behaviour exactly (old id pattern only,
`UNMATCHED_GRADUATE`).

**Record without an email (`REGISTRATION_LINK_EMPTY_EMAIL`, on by default, needs `REGISTRATION_APPLY`).** The portal's
sign-in with a national ID sends a person whose record has no email at all to the registration form (ID locked, sign-in
email). Before the duplicate checks of step 2: if the request's ID is on exactly one active Alumni record (both ID forms;
a passport-like ID, 5–20 capital letters/digits, exactly), its `email_main` and `email_extra` are both empty, and the
email is on no other active record (search and the local list), the request's email is written into that record's
`email_main` and the change ends `בוצע` (parent `alumni_id` = the ID; `text_mm90g839` not written; the two steps below
add the Education record and the empty fields).
The record is read again right before the write: another email there by then ⇒ `GRADUATE_EMAIL_ADDED`. Its main email
already this one (a repeat or a resumed run) ⇒ `בוצע` with no write. Anything else follows the rules above
(`GRADUATE_ALREADY_EXISTS`, `EMAIL_IN_USE`, a new graduate); a passport-like ID never creates one (`INVALID_NATIONAL_ID`, or
`GRADUATE_ALREADY_EXISTS` when records carry it). `REGISTRATION_LINK_EMPTY_EMAIL=false` = the previous behaviour exactly.

Two more steps of that link, each with its own switch (on by default; both need `REGISTRATION_LINK_EMPTY_EMAIL`), planned
and converted before anything is written (a bad value or a missing label fails first, as in the create path):
* `REGISTRATION_LINK_FILL_EMPTY`: after the email, the request's `first_name`, `last_name` and `mobile` (the Alumni
  columns the create path writes, apart from the email) are written into the record, each **only where the record's
  field is empty**; a value is never overwritten, `national_id` is never written. A value that would not be written is
  not checked.
* `REGISTRATION_LINK_EDUCATION`: then the Education record is created from the request exactly as for a new graduate
  (`educationFields`, the same department rule), with `alumni_id` = the ID as the record stores it. None when the graduate
  already has an active Education record whose institution is Shenkar (any ID form; logged `link_education_skipped_existing`),
  and none when the request has no education data (no department and no 4-digit year). If the create fails, the change
  ends `נכשל` with its reason (email and fields stay written); approving again completes it.
* Repeats and crashes: the intent is recorded before each step (stage `fill` / `education`, hashes and ids only). A run
  resumed after a crash validates again from monday: the email is then already linked, filled fields are no longer
  empty, and a created Education record is a Shenkar one, so nothing is written twice; a crash or lost answer right
  after the Education create is reconciled first, as in the create path. `text_mm90g839` stays unwritten (a re-run would
  otherwise take the create path).
* Either switch `false` = that step is skipped, as before; both `false` = the email-only link exactly as before.

Limits: monday's search can lag behind a just-created item. If a create's answer is lost and the search does not show the
new record yet, the change ends `MUTATION_FAILED_NOT_APPLIED`; approving again then stops with `GRADUATE_ALREADY_EXISTS`
(no second record) and needs a person to link the subitem (`text_mm90g839`) to the record. `mobile` must be digits with
optional `+`, spaces, `-`, `(`, `)` (7–15 digits), otherwise `INVALID_VALUE_INVALID_PHONE`; the portal's registration
form checks the phone with the same rule (`registrationChecks.ts`, `isValidPhone`).

## Portal referrals (`REFERRAL_APPLY`, on by default)
The portal's standalone referral requests have `ext_req_id` = `REF-<14 hex>` (a known graduate, `req_type` = `עדכון בוגר
קיים`). With `REFERRAL_APPLY` on their `CHG-REF-…` subitems are applied like any referral create; `false` = previous
behaviour (ignored as an invalid change id). Independent of `REGISTRATION_APPLY`; both `false` = the old behaviour exactly.

## Sync / parent status
Subitem `color_mm90k1tq`: `בתהליך` → `בוצע` / `נכשל`.

**Failure reason for staff (`FAILURE_REASON_WRITE`, on by default).** When a change ends `נכשל`, or in manual review (also
`UNMATCHED_GRADUATE`, whose sync column is left alone), a short Hebrew reason with what to do is written to the subitem
column `סיבת דחייה` (`text_mm903ne6`, read by the approval app). Texts are in `src/mapping/failureReasons.ts`: one per code
(a test scans the source so every code has one), families for `INVALID_VALUE_…` and `MONDAY_REJECTED_…`, and a fallback
`שגיאה טכנית בהחלת השינוי. קוד לבירור: [CODE]`. Every text ends with the code in brackets and contains no personal value.
It is written only while the decision is `מאושר`, so a reviewer's rejection reason is never overwritten; after a later
success the column is cleared, but only if it holds a text this backend wrote (ends with `[CODE]`). The write is best
effort and never changes the outcome. `TARGET_BUSY` is not a failure (the change waits and runs later), so it never shows.
`FAILURE_REASON_WRITE=false` = nothing is written to that column, as before.

Parent application status `color_mm9085gm` combines each subitem's decision (`color_mm90s5mz`) and sync status (`color_mm90k1tq`), read from monday.
**A rejected subitem is marked `בוצע`** (nothing is executed for it) by the parent recalculation, which also backfills older rejected
subitems; only rejected subitems' sync column is ever written this way. Then:

* no subitems → `טרם הוחל` (default)
* at least one subitem not yet approved or rejected → `בתהליך` (even if its sync column still says `בוצע`)
* **every** subitem, rejected ones included, is `בוצע` → `הושלם`
* otherwise: no approved subitem has started yet (all `טרם בוצע`) → `טרם הוחל`; any approved one running, failed or partly done → `בתהליך`

If a rejected subitem is approved again, its stale `בוצע` is reset to `בתהליך` as soon as its change is claimed, so the parent cannot look
completed before the change really ran. A change rejected while it is being processed is not marked `נכשל`.

It is recalculated after every execution and whenever a
reviewer sets a decision to `נדחה` or `ממתין לאישור` (the webhook enqueues a parent-refresh job), because rejecting the last pending
subitem completes the request. Only labels that exist on the live parent column are written, nothing is created (older names
`מתבצע`/`בוצע` are used if the column still has those). The parent is written only when its label actually changes, and only that one
column: the approval decisions and the reviewer's `req_status` are never touched. Parent-label problems never block applying a change.
Concurrency: refreshes are serialized per parent by a durable leased lock + dirty flag; the holder recalculates from fresh monday state
until no newer request arrived, so a stale calculation can never be the last write. A failed parent update never affects the subitem
result: the parent stays dirty and the worker's periodic sweep retries it.

**New rule (`PARENT_STATUS_RULE_V2`, on by default; `false` = the rule above exactly).** Rejected subitems are still marked
`בוצע` first and otherwise do not count. Then, in this order:

* no subitems → `טרם הוחל`
* an approved subitem whose sync is not final (empty, `טרם בוצע`, `בתהליך`) → `בתהליך` (queued or running)
* else an approved subitem `נכשל` → `נכשל` (a **new label**: the owner adds it to `סטאטוס החלה`; while it is missing,
  `בתהליך` is written and `parent_status_label_fallback` is logged, never an error)
* else a subitem with no final decision (neither approved nor rejected) → `טרם הוחל`
* else → `הושלם`

With it on, a decision that was cleared (no label) also refreshes the parent via the webhook, like `נדחה` / `ממתין לאישור`.
The parent is refreshed after every change that ends: applied, failed (every code that writes `נכשל`, manual review
included), rejected or reset. A manual-only case (`UNMATCHED_GRADUATE`) writes no sync status and does not refresh it, as before.

## Environment
See `.env.example`. Required: `MONDAY_API_TOKEN`. Optional switches `REGISTRATION_APPLY`, `REGISTRATION_LINK_EMPTY_EMAIL`, `REFERRAL_APPLY`, `FAILURE_REASON_WRITE`,
`COMPANY_BOARD_SYNC`, `ROLE_BOARD_SYNC`, `REGISTRATION_DEPARTMENT_OTHER`, `PARENT_STATUS_RULE_V2`, `REGISTRATION_LINK_EDUCATION`
and `REGISTRATION_LINK_FILL_EMPTY` (each on when unset or empty; `false` turns it off; any other value is refused at start-up).
`COMPANY_BOARD_SYNC` / `ROLE_BOARD_SYNC`: after an approved career change that set a company / a job title is applied
(`בוצע`), the name is added to the companies board (`COMPANIES`) / the roles board (`ROLES`, `5109765930`) in
`src/mapping/boards.ts` when its comparison key (`companyKey` / `roleKey`) is not there yet, with source `פורטל`. Best
effort: a failure there is only logged (no names) and never changes the approval. `WEBHOOK_TOKEN` is optional (if set, the webhook URL must end with `?token=<value>`; if unset the endpoint is open, which is safe because events only enqueue a subitem id and everything is re-verified in monday).

## Local development
```bash
npm install
npm test            # unit + integration tests against an in-memory fake monday
npm run build
cp .env.example .env   # fill in MONDAY_API_TOKEN
npm run dev            # starts the backend AND the monday tunnel (prints the public URL); loads .env automatically
npm run dev:server     # backend only
curl -s -XPOST localhost:3000/handle-approval -H 'content-type: application/json' -d '{"challenge":"abc"}'
```
`npm run dev` also runs `mapps tunnel:create -p 3000` (monday apps CLI), which prints the public URL monday uses to reach your machine (port 3000; edit `dev:tunnel` in package.json if you change `PORT`).

## Webhook setup
Per monday's docs, subitem column changes need the **`change_subitem_column_value`** event, created on the **parent board** (`5107220927`); `change_status_column_value` / `change_specific_column_value` do not cover subitem columns. The payload for this event is not documented, so the handler accepts `pulseId`/`itemId`, `columnId`, `value.label.text`, optional `parentItemId`, and re-verifies everything by re-fetching.
```graphql
mutation {
  create_webhook(
    board_id: 5107220927
    url: "https://YOUR_HOST/handle-approval"
    event: change_subitem_column_value
  ) { id board_id }
}
```
(URL max 255 chars.) Failed deliveries are retried by monday once a minute for 30 minutes — handled idempotently. Optionally create the webhook with an integration-app token and set `MONDAY_SIGNING_SECRET` to also verify the JWT.

## Operator endpoints (need `ADMIN_TOKEN`)
`GET /admin/changes/:changeId`; `POST /admin/changes/:changeId/resolve {"outcome":"applied"|"not_applied"}` after verifying monday by hand for a `manual_review` change.

## Logging
JSON lines; only ids, states and error codes. Keys that can carry personal data/secrets are redacted by an allow-by-default **deny-list** in `logger.ts`.

## Deploying to monday code (`npm run deploy`)
`npm run deploy` builds and runs `mapps code:push`. **Do not deploy yet:** the idempotency/crash-recovery state lives in a local SQLite
file (`DB_PATH`), and monday code containers have no persistent disk. After a restart or redeploy the state is lost, so already-applied
changes would be processed again (duplicate record creation, updates re-applied). Needed first: move the state store to a persistent
backend (monday's managed database or an external DB) and keep a single writer. Registrations are partly protected against
a lost state: their own Alumni record is found again through `text_mm90g839` (never a second one), and the Education record
through the identical-record check; if that Education record was edited in between, a re-run would create a second one. Also required: `mapps init` (app id / `.mappsrc`),
environment variables via `mapps code:env`, listening on the port monday code expects, and a Node version with `node:sqlite` (or the new store).
