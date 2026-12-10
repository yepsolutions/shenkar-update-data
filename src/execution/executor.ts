import { text, type MItem, type MondayApi } from "../domain";
import {
  DeferredError,
  LeaseLostError,
  ManualOnlyError,
  ManualReviewError,
  MondayIncompleteError,
  MondayRejectedError,
  MondayTransientError,
  MondayUncertainError,
  ValidationError,
} from "../errors";
import type { Logger } from "../logger";
import { BOARDS, LABELS, PARENT_BOARD_ID, PARENT_COLS, SUBITEM_BOARD_ID, SUB_COLS } from "../mapping/boards";
import { comparableOfItem, type ConvertOpts } from "../mapping/convert";
import { failureReasonText, isServiceReason } from "../mapping/failureReasons";
import type { SchemaGuard } from "../monday/schema";
import type { Store } from "../store/store";
import { changeIdPattern, parseChange, type ChangeRequest } from "../validation/change";
import type { CompanySync, RoleSync } from "./companySync";
import { ParentStatusSync } from "./parentStatus";
import { buildPlan, intentOf, reconcile, type Intent, type Plan } from "./plan";
import {
  buildEmailLinkPlan,
  buildLinkExtras,
  buildRegistrationPlan,
  createIntentOf,
  emailLinkIntent,
  isEmailLinkIntent,
  isRegistrationIntent,
  linkFillValues,
  linkState,
  registrationEmailKey,
  registrationIntent,
  type CreateStep,
  type EmailLinkIntent,
  type EmailLinkPlan,
  type LinkExtrasPlan,
  type LinkFillValue,
  type RegistrationIntent,
  type RegistrationPlan,
} from "./registration";

export interface ExecutorDeps {
  api: MondayApi;
  store: Store;
  schema: SchemaGuard;
  log: Logger;
  convert: ConvertOpts;
  /** REGISTRATION_APPLY switch; on unless exactly false (false = previous behaviour). */
  registrationApply?: boolean;
  /** REFERRAL_APPLY switch (CHG-REF-… ids); on unless exactly false (false = previous behaviour). */
  referralApply?: boolean;
  /** FAILURE_REASON_WRITE switch; on unless exactly false (false = nothing written to the reason column). */
  failureReasonWrite?: boolean;
  /**
   * REGISTRATION_LINK_EMPTY_EMAIL switch; on unless exactly false: a registration whose ID is on one record without any
   * email writes the request's email into that record instead of creating a graduate. false = previous behaviour.
   */
  registrationLinkEmptyEmail?: boolean;
  /** COMPANY_BOARD_SYNC: set only when the switch is on; absent = previous behaviour (no companies board access). */
  companySync?: CompanySync;
  /** ROLE_BOARD_SYNC: set only when the switch is on; absent = previous behaviour (no roles board access). */
  roleSync?: RoleSync;
  /**
   * REGISTRATION_DEPARTMENT_OTHER switch; on unless exactly false: a registration's unlisted department is written as
   * department "אחר" + degree_free with the faculty empty. false = previous behaviour (faculty "אחר" + degree_free).
   */
  registrationDepartmentOther?: boolean;
  /**
   * PARENT_STATUS_RULE_V2 switch; on unless exactly false: the request's apply status follows the new rule (parentStatus.ts
   * deriveApplicationStatusV2, with the label נכשל). false = previous rule exactly.
   */
  parentStatusRuleV2?: boolean;
  /**
   * REGISTRATION_LINK_EDUCATION switch; on unless exactly false (needs REGISTRATION_LINK_EMPTY_EMAIL): the link path also
   * creates the Education record from the request, unless the graduate already has a Shenkar one. false = previous behaviour.
   */
  registrationLinkEducation?: boolean;
  /**
   * REGISTRATION_LINK_FILL_EMPTY switch; on unless exactly false (needs REGISTRATION_LINK_EMPTY_EMAIL): the link path writes
   * the request's first_name / last_name / mobile into the record only where that field is empty. false = previous behaviour.
   */
  registrationLinkFillEmpty?: boolean;
}

export type Outcome =
  | { status: "ignored"; reason: string }
  | { status: "skipped"; reason: string; changeId: string }
  | { status: "applied" | "failed" | "manual_review" | "lease_lost"; changeId: string; code?: string };

export class Executor {
  private readonly parents: ParentStatusSync;

  constructor(private readonly d: ExecutorDeps) {
    this.parents = new ParentStatusSync(d.api, d.store, d.log, d.parentStatusRuleV2 !== false);
  }

  private get registration(): boolean {
    return this.d.registrationApply !== false;
  }

  private get linkEmptyEmail(): boolean {
    return this.registration && this.d.registrationLinkEmptyEmail !== false;
  }

  /** What the link path does besides the email (each switch on unless exactly false; both need the link path). */
  private get linkExtras(): { education: boolean; fill: boolean } {
    return {
      education: this.linkEmptyEmail && this.d.registrationLinkEducation !== false,
      fill: this.linkEmptyEmail && this.d.registrationLinkFillEmpty !== false,
    };
  }

  /** The switches, as parseChange / changeIdPattern take them. */
  private get switches() {
    return { registration: this.registration, referral: this.d.referralApply !== false, linkEmptyEmail: this.linkEmptyEmail };
  }

  /** For an applied create: the id of its record if that record no longer exists/active on the expected board. */
  private async missingCreatedRecord(changeId: string): Promise<string | null> {
    const row = this.d.store.get(changeId);
    if (!row || row.state !== "applied" || !row.result_item_id || !row.intent) return null;
    let intent: { kind?: string; boardId?: string };
    try {
      intent = JSON.parse(row.intent);
    } catch {
      return null;
    }
    if (intent.kind !== "create") return null; // updates / deletes / opt-outs are never re-applied
    const item = await this.d.api.getItem(row.result_item_id); // transient errors propagate → job retried
    const present = !!item && item.boardId === intent.boardId && item.state === "active";
    return present ? null : row.result_item_id;
  }

  /** A reviewer changed a decision (e.g. rejected): recalculate the parent of that subitem. */
  async refreshParentOfSubitem(subitemId: string): Promise<void> {
    const sub = await this.d.api.getItem(subitemId); // transient errors propagate → job retried
    if (!sub || sub.boardId !== SUBITEM_BOARD_ID || !sub.parentId) return;
    await this.refreshParent(sub.parentId);
  }

  /** Retry parent-status updates that failed earlier (called periodically by the worker). */
  sweepParents(): Promise<number> {
    return this.parents.sweep();
  }

  private async setSync(subitemId: string, label: string, extra: Record<string, unknown> = {}) {
    try {
      await this.d.api.changeColumns(SUBITEM_BOARD_ID, subitemId, { [SUB_COLS.sync]: { label }, ...extra });
    } catch (e) {
      // Control-column writes are idempotent: an unknown outcome is simply retried, never a manual-review case.
      if (e instanceof MondayUncertainError) throw new MondayTransientError("status write outcome unknown");
      throw e;
    }
  }

  /** Best-effort status write; failure here must not mask the real outcome. */
  private async setSyncQuiet(subitemId: string, label: string) {
    try {
      await this.setSync(subitemId, label);
    } catch {
      this.d.log.warn("sync_status_write_failed", { subitemId });
    }
  }

  /**
   * Best effort, never throws (FAILURE_REASON_WRITE): put the Hebrew failure reason into "סיבת דחייה", or clear a
   * reason this backend wrote earlier (reason = null). Only while the subitem is approved: a staff member's rejection
   * reason (decision נדחה) is never touched, and a clear never removes text that this backend did not write.
   */
  private async writeReasonQuiet(subitemId: string, code: string | null) {
    if (this.d.failureReasonWrite === false) return;
    try {
      const sub = await this.d.api.getItem(subitemId);
      if (!sub || sub.boardId !== SUBITEM_BOARD_ID || text(sub, SUB_COLS.decision) !== LABELS.approved) return;
      const current = text(sub, SUB_COLS.failureReason);
      const wanted = code === null ? "" : failureReasonText(code);
      if (current === wanted) return;
      if (code === null && !isServiceReason(current)) return;
      await this.d.api.changeColumns(SUBITEM_BOARD_ID, subitemId, { [SUB_COLS.failureReason]: wanted });
    } catch {
      this.d.log.warn("failure_reason_write_failed", { subitemId });
    }
  }

  /** Never throws: a parent-status problem must not change or lose the subitem's execution result. */
  private async refreshParent(parentId: string | undefined) {
    try {
      await this.parents.refresh(parentId);
    } catch (e) {
      this.d.log.warn("parent_status_refresh_error", { parentId, err: e as Error });
    }
  }

  async process(subitemId: string, expectedParentId?: string | null): Promise<Outcome> {
    const { api, store, log } = this.d;
    const sub = await api.getItem(subitemId); // transient errors propagate → job retried
    if (!sub || sub.boardId !== SUBITEM_BOARD_ID) return { status: "ignored", reason: "wrong_board_or_missing" };
    if (text(sub, SUB_COLS.decision) !== LABELS.approved) return { status: "ignored", reason: "not_approved" };
    if (expectedParentId && sub.parentId !== expectedParentId) return { status: "ignored", reason: "parent_mismatch" };
    const changeId = text(sub, SUB_COLS.changeId);
    if (!changeIdPattern(this.switches).test(changeId)) {
      log.warn("missing_or_invalid_change_id", { subitemId });
      return { status: "ignored", reason: "invalid_change_id" };
    }

    let claim = store.claim(changeId, subitemId, sub.parentId ?? null);
    if (!claim.acquired && claim.reason === "applied") {
      // Safety net for created records: if the record this change created is gone, create it again.
      const missing = await this.missingCreatedRecord(changeId);
      if (missing && store.reopenAppliedCreate(changeId, missing)) {
        log.warn("created_record_missing_reapplying", { changeId });
        claim = store.claim(changeId, subitemId, sub.parentId ?? null);
      }
    }
    if (!claim.acquired) {
      log.info("change_skipped", { changeId, reason: claim.reason });
      return { status: "skipped", reason: claim.reason, changeId };
    }
    const { owner, row } = claim;
    log.info("change_claimed", { changeId, phase: row.phase, attempt: row.attempts });
    if (text(sub, SUB_COLS.sync) === LABELS.syncDone && row.phase === "validating") {
      // Stale בוצע (e.g. the subitem was rejected, which marks it בוצע, and then approved again): this change
      // is not applied yet, so show it as in progress right away so the parent cannot look completed.
      await this.setSyncQuiet(subitemId, LABELS.syncRunning);
      await this.refreshParent(sub.parentId);
    }

    try {
      const out = await this.run(changeId, owner, subitemId, row.phase, row.intent, row.result_item_id);
      await this.refreshParent(sub.parentId);
      return out;
    } catch (e) {
      return await this.handleError(e, changeId, owner, subitemId, sub.parentId);
    }
  }

  private async handleError(
    e: unknown,
    changeId: string,
    owner: string,
    subitemId: string,
    parentId?: string,
  ): Promise<Outcome> {
    const { store, log } = this.d;
    if (e instanceof LeaseLostError) {
      log.warn("lease_lost", { changeId });
      return { status: "lease_lost", changeId };
    }
    if (e instanceof MondayTransientError || e instanceof DeferredError) {
      store.release(changeId, owner); // keep phase/intent; job will be retried
      throw e;
    }
    let state: "failed" | "manual_review" = "failed";
    let code = "INTERNAL_ERROR";
    let writeSync = true;
    if (e instanceof ValidationError) code = e.code;
    else if (e instanceof MondayRejectedError) code = "MONDAY_REJECTED_" + e.code;
    else if (e instanceof MondayIncompleteError) {
      // Fail closed: before any mutation the change simply fails; during a mutation the outcome cannot be verified.
      code = e.code;
      if (store.get(changeId)?.phase === "mutating") state = "manual_review";
    } else if (e instanceof ManualReviewError) {
      state = "manual_review";
      code = e.code;
    } else if (e instanceof ManualOnlyError) {
      state = "manual_review";
      code = e.code;
      writeSync = false;
    } else {
      // Unknown error: if a mutation may be in flight we cannot know the outcome.
      const row = store.get(changeId);
      if (row && (row.phase === "mutating" || e instanceof MondayUncertainError)) {
        state = "manual_review";
        code = e instanceof MondayUncertainError ? "UNCERTAIN_OUTCOME" : "UNEXPECTED_DURING_MUTATION";
      }
      log.error("unexpected_error", { changeId, err: e as Error });
    }
    try {
      store.finish(changeId, owner, state, code);
    } catch (le) {
      if (le instanceof LeaseLostError) return { status: "lease_lost", changeId };
      throw le;
    }
    // Detail = column/board ids only (never values); helps diagnose SCHEMA_DRIFT etc.
    const detail = e instanceof Error && e.message !== code && !(e instanceof MondayRejectedError) ? e.message : undefined;
    log.warn("change_not_applied", { changeId, state, code, detail });
    if (writeSync) {
      // A change rejected while it was being processed is not a failure; the parent refresh marks it בוצע.
      if (code !== "NO_LONGER_APPROVED") await this.setSyncQuiet(subitemId, LABELS.syncFailed);
    }
    // Reason for staff, also for manual-only cases (e.g. UNMATCHED_GRADUATE) whose sync column is left alone.
    if (code !== "NO_LONGER_APPROVED") await this.writeReasonQuiet(subitemId, code);
    if (writeSync) await this.refreshParent(parentId);
    return { status: state, changeId, code };
  }

  private async loadAndParse(subitemId: string): Promise<{ sub: MItem; req: ChangeRequest }> {
    const { api } = this.d;
    // Safety rule 1: re-fetch the subitem and confirm it is still approved.
    const sub = await api.getItem(subitemId);
    if (!sub || text(sub, SUB_COLS.decision) !== LABELS.approved) throw new ValidationError("NO_LONGER_APPROVED");
    if (!sub.parentId) throw new ValidationError("PARENT_MISSING");
    const parent = await api.getItem(sub.parentId);
    if (!parent || parent.boardId !== PARENT_BOARD_ID) throw new ValidationError("PARENT_NOT_FOUND");
    return { sub, req: parseChange(sub, parent, this.switches) };
  }

  private async run(
    changeId: string,
    owner: string,
    subitemId: string,
    phase: string,
    intentJson: string | null,
    resultItemId: string | null,
    depth = 0,
  ): Promise<Outcome> {
    const { api, store, log } = this.d;

    if (phase === "mutated") {
      let done: unknown = null;
      try {
        done = intentJson ? JSON.parse(intentJson) : null;
      } catch {
        done = null; // not a registration; finalize exactly as before
      }
      if (isEmailLinkIntent(done)) return this.finalizeEmailLink(changeId, owner, subitemId, done.nationalId);
      if (isRegistrationIntent(done) && resultItemId)
        return this.finalizeRegistration(changeId, owner, subitemId, resultItemId, done.nationalId);
      return this.finalize(changeId, owner, subitemId, resultItemId);
    }

    if (phase === "mutating") {
      // Crash (or ambiguous error) after the intent was recorded: reconcile before anything else.
      if (!intentJson) throw new ManualReviewError("INTENT_MISSING");
      const recorded = JSON.parse(intentJson);
      if (isRegistrationIntent(recorded)) return this.resumeRegistration(changeId, owner, subitemId, recorded, depth);
      if (isEmailLinkIntent(recorded)) {
        const link = recorded as EmailLinkIntent;
        if (link.stage === "education" && link.education) {
          // The Education create may or may not have happened (REGISTRATION_LINK_EDUCATION): reconcile it as the create
          // path does. Email and fields were done before this stage. Not found: validate again (below), where the Shenkar
          // check decides afresh (a record that did get created is a Shenkar one, so none is created twice).
          const rec = await reconcile(api, link.education);
          log.info("reconciled", { changeId, result: rec.status });
          if (rec.status === "applied") {
            store.setMutated(changeId, owner, null);
            return this.finalizeEmailLink(changeId, owner, subitemId, link.nationalId);
          }
        }
        // The email write may or may not have happened: validate again. The record then shows this email (done, no
        // second write), still none (written again; the write is idempotent) or another one (fails). The same holds for
        // the fields filled only where empty (REGISTRATION_LINK_FILL_EMPTY).
        if (depth >= 1) throw new ManualReviewError("RETRY_AFTER_RECONCILE_EXHAUSTED");
        store.clearIntent(changeId, owner);
        return this.run(changeId, owner, subitemId, "validating", null, null, depth + 1);
      }
      const rec = await reconcile(api, recorded as Intent);
      log.info("reconciled", { changeId, result: rec.status });
      if (rec.status === "applied") {
        store.setMutated(changeId, owner, rec.itemId ?? null);
        return this.finalize(changeId, owner, subitemId, rec.itemId ?? null);
      }
      if (depth >= 1) throw new ManualReviewError("RETRY_AFTER_RECONCILE_EXHAUSTED");
      store.clearIntent(changeId, owner);
      return this.run(changeId, owner, subitemId, "validating", null, null, depth + 1);
    }

    // validating
    await this.d.schema.assertControlLabels();
    await this.d.schema.assertTechnicalColumns();
    const { req } = await this.loadAndParse(subitemId);
    if (req.op === "register") return this.runRegistration(changeId, owner, subitemId, req);
    const parentOf = req.parentId;
    // Sequential execution per graduate+board: the last successfully executed approval determines the value.
    if (!store.acquireLock(`${req.board.id}:${req.nationalId}`, changeId)) {
      log.info("target_busy", { changeId });
      throw new DeferredError("TARGET_BUSY");
    }
    const plan = await buildPlan(req, this.d);
    store.renew(changeId, owner);

    if (plan.kind === "opt_out") {
      log.info("opt_out_plan", { changeId, targets: plan.targets.length, skippedOwnership: plan.skippedOwnership });
      if (plan.targets.length === 0) {
        // Nothing to change on the source board: complete the approved change without any target write.
        store.setMutated(changeId, owner, null);
        return this.finalize(changeId, owner, subitemId, null);
      }
    }

    await this.setSync(subitemId, LABELS.syncRunning);
    await this.refreshParent(parentOf);
    // Last look before the irreversible step: still approved?
    await this.loadAndParse(subitemId);

    store.beginMutation(changeId, owner, intentOf(plan));
    let newId: string | null = null;
    try {
      newId = await this.execute(plan, changeId, owner);
    } catch (e) {
      if (e instanceof MondayRejectedError) {
        store.clearIntent(changeId, owner);
        throw e;
      }
      if (e instanceof MondayUncertainError || e instanceof MondayTransientError) {
        log.warn("mutation_outcome_uncertain", { changeId });
        const rec = await reconcile(api, intentOf(plan)); // ambiguity → ManualReviewError
        if (rec.status === "applied") {
          newId = rec.itemId ?? null;
        } else {
          store.clearIntent(changeId, owner);
          throw new ValidationError("MUTATION_FAILED_NOT_APPLIED");
        }
      } else {
        throw e;
      }
    }
    store.setMutated(changeId, owner, newId);
    const out = await this.finalize(changeId, owner, subitemId, newId);
    // Applied (בוצע): add the company name to the companies board. Best effort, never throws.
    if (this.d.companySync) await this.d.companySync.afterApplied(req);
    // Applied (בוצע): add the job title to the roles board. Best effort, never throws.
    if (this.d.roleSync) await this.d.roleSync.afterApplied(req);
    return out;
  }

  // ---- registration of an unrecognized graduate (REGISTRATION_APPLY) ---------------------------------------------
  // Steps: Alumni record (created, or adopted from text_mm90g839) → progress recorded locally, then its id written to
  // text_mm90g839 → Education record (created, or an identical one adopted) → parent alumni_id → sync בוצע.
  // Every step is idempotent or reconciled from monday, so a crash or a lost answer never creates a second record, and a
  // lost local state never a second Alumni record (the Education record is then found by the identical-record check).

  /** Idempotent control-column write: an unknown outcome is retried later, never a manual-review case. */
  private async controlWrite(boardId: string, itemId: string, values: Record<string, unknown>) {
    try {
      await this.d.api.changeColumns(boardId, itemId, values);
    } catch (e) {
      if (e instanceof MondayUncertainError) throw new MondayTransientError("control write outcome unknown");
      throw e;
    }
  }

  private async runRegistration(changeId: string, owner: string, subitemId: string, req: ChangeRequest): Promise<Outcome> {
    const { store, log } = this.d;
    // Same per-graduate locks as ordinary changes on these two boards, plus one on the email (hashed) so two
    // registrations with the same email never run at the same time.
    const emailLock = req.op === "register" ? `email:${registrationEmailKey(req.fields.email_main)}` : "";
    for (const key of [`${BOARDS.alumni.id}:${req.nationalId}`, `${BOARDS.education.id}:${req.nationalId}`, emailLock]) {
      if (!store.acquireLock(key, changeId)) {
        log.info("target_busy", { changeId });
        throw new DeferredError("TARGET_BUSY");
      }
    }
    const registered = (idKey: string, emailKey: string) => store.registeredRecords(idKey, emailKey);
    if (this.linkEmptyEmail) {
      // Before today's duplicate checks: the ID's one record has no email at all ⇒ write this email into it.
      const link = await buildEmailLinkPlan(req, this.d, registered);
      if (link) {
        // REGISTRATION_LINK_EDUCATION / REGISTRATION_LINK_FILL_EMPTY: planned (values converted) before anything is written.
        const extras = await buildLinkExtras(req, this.d, link, this.linkExtras);
        return this.runEmailLink(changeId, owner, subitemId, req, link, extras);
      }
    }
    const plan = await buildRegistrationPlan(req, this.d, registered);
    store.renew(changeId, owner);

    await this.setSync(subitemId, LABELS.syncRunning);
    await this.refreshParent(req.parentId);
    // Last look before the irreversible step: still approved?
    await this.loadAndParse(subitemId);

    let alumniId = plan.adoptedAlumniId ?? null;
    if (alumniId) {
      log.info("registration_alumni_adopted", { changeId, itemId: alumniId });
    } else {
      store.beginMutation(changeId, owner, registrationIntent(plan, "alumni", null));
      alumniId = await this.createStep(plan.alumni, changeId, owner);
      log.info("registration_alumni_created", { changeId, itemId: alumniId });
    }
    return this.registrationEducation(changeId, owner, subitemId, plan, alumniId);
  }

  private async registrationEducation(
    changeId: string,
    owner: string,
    subitemId: string,
    plan: RegistrationPlan,
    alumniId: string,
  ): Promise<Outcome> {
    const { store, log } = this.d;
    // Known locally at once, so a registration of the same person right after this one is stopped even while monday's
    // search does not show the new record yet.
    store.rememberRegistration(alumniId, plan.idKey, plan.emailKey);
    // Progress first in SQLite, then in monday: a retry adopts this Alumni record even without the local state.
    store.beginMutation(changeId, owner, registrationIntent(plan, "education", alumniId));
    await this.controlWrite(SUBITEM_BOARD_ID, subitemId, { [SUB_COLS.targetRecordId]: alumniId });
    if (plan.education.existingId) {
      log.info("create_skipped_identical_exists", { itemId: plan.education.existingId, board: plan.education.boardId });
    } else {
      const educationId = await this.createStep(plan.education, changeId, owner);
      log.info("registration_education_created", { changeId, itemId: educationId });
    }
    store.setMutated(changeId, owner, alumniId);
    return this.finalizeRegistration(changeId, owner, subitemId, alumniId, plan.nationalId);
  }

  /** One create, with the same lost-answer handling as ordinary creates. */
  private async createStep(step: CreateStep, changeId: string, owner: string): Promise<string> {
    const { api, store, log } = this.d;
    try {
      return await api.createItem(step.boardId, step.name, step.values);
    } catch (e) {
      if (e instanceof MondayRejectedError) {
        store.clearIntent(changeId, owner);
        throw e;
      }
      if (e instanceof MondayUncertainError || e instanceof MondayTransientError) {
        log.warn("mutation_outcome_uncertain", { changeId });
        const rec = await reconcile(api, createIntentOf(step)); // ambiguity → ManualReviewError
        if (rec.status === "applied" && rec.itemId) return rec.itemId;
        store.clearIntent(changeId, owner);
        throw new ValidationError("MUTATION_FAILED_NOT_APPLIED");
      }
      throw e;
    }
  }

  /** Crash or ambiguous error in the middle of a registration: reconcile the step that was in flight. */
  private async resumeRegistration(
    changeId: string,
    owner: string,
    subitemId: string,
    intent: RegistrationIntent,
    depth: number,
  ): Promise<Outcome> {
    const { api, store, log } = this.d;
    let alumniId = intent.alumniId;
    if (intent.stage === "alumni") {
      const rec = await reconcile(api, intent.alumni);
      log.info("reconciled", { changeId, result: rec.status });
      if (rec.status === "applied" && rec.itemId) {
        alumniId = rec.itemId;
        store.beginMutation(changeId, owner, { ...intent, stage: "education", alumniId });
      }
    }
    if (alumniId) {
      // Make sure monday knows the Alumni record of this registration before anything else.
      await this.controlWrite(SUBITEM_BOARD_ID, subitemId, { [SUB_COLS.targetRecordId]: alumniId });
      if (intent.stage === "education") {
        const rec = await reconcile(api, intent.education);
        log.info("reconciled", { changeId, result: rec.status });
        if (rec.status === "applied") {
          store.setMutated(changeId, owner, alumniId);
          return this.finalizeRegistration(changeId, owner, subitemId, alumniId, intent.nationalId);
        }
      }
    }
    if (depth >= 1) throw new ManualReviewError("RETRY_AFTER_RECONCILE_EXHAUSTED");
    // Start again from validation: the Alumni record (if any) is adopted via text_mm90g839, the duplicate rules apply.
    store.clearIntent(changeId, owner);
    return this.run(changeId, owner, subitemId, "validating", null, null, depth + 1);
  }

  /** Both records exist: link the parent request to the graduate (alumni_id = the ID), then mark the subitem done. */
  private async finalizeRegistration(
    changeId: string,
    owner: string,
    subitemId: string,
    alumniId: string,
    nationalId: string,
  ): Promise<Outcome> {
    await this.linkParentRequest(changeId, subitemId, nationalId);
    return this.finalize(changeId, owner, subitemId, alumniId);
  }

  /** The parent request's alumni_id = the ID (only that column; req_type and the reviewer's columns are never touched). */
  private async linkParentRequest(changeId: string, subitemId: string, nationalId: string) {
    const { api, log } = this.d;
    const sub = await api.getItem(subitemId);
    if (sub?.parentId) {
      const parent = await api.getItem(sub.parentId);
      if (parent && parent.boardId === PARENT_BOARD_ID && text(parent, PARENT_COLS.nationalId) !== nationalId) {
        await this.controlWrite(PARENT_BOARD_ID, parent.id, { [PARENT_COLS.nationalId]: nationalId });
        log.info("registration_parent_linked", { changeId, parentId: parent.id });
      }
    }
  }

  // ---- record without an email (REGISTRATION_LINK_EMPTY_EMAIL) ----------------------------------------------------
  // Steps: still approved → the record read again right before the write → email_main written (intent recorded first; a
  // lost answer is checked by reading the record) → local registrations list → parent alumni_id → sync בוצע. Nothing is
  // created, and text_mm90g839 is not written (it marks a record this registration created).
  // With REGISTRATION_LINK_FILL_EMPTY / REGISTRATION_LINK_EDUCATION (on by default), after the local list: the record's
  // empty name/mobile fields are filled (intent stage "fill") → the Education record is created unless the graduate has a
  // Shenkar one (intent stage "education", reconciled like the create path) → parent alumni_id → sync בוצע. A re-run
  // validates again from monday: the email is then "linked", filled fields are no longer empty, and a created Education
  // record is a Shenkar one, so nothing is written twice. text_mm90g839 stays unwritten (a re-run would take the create path).

  private async runEmailLink(
    changeId: string,
    owner: string,
    subitemId: string,
    req: ChangeRequest,
    plan: EmailLinkPlan,
    extras: LinkExtrasPlan = {},
  ): Promise<Outcome> {
    const { api, store, log } = this.d;
    if (req.op !== "register") throw new ValidationError("NOT_A_REGISTRATION");
    store.renew(changeId, owner);
    await this.setSync(subitemId, LABELS.syncRunning);
    await this.refreshParent(req.parentId);
    // Last look before the write: still approved?
    await this.loadAndParse(subitemId);

    // The record again, read directly: it may have changed since the check.
    const record = await api.getItem(plan.alumniId);
    const alumni = BOARDS.alumni;
    if (
      !record ||
      record.state !== "active" ||
      record.boardId !== alumni.id ||
      !plan.forms.includes((record.columns[alumni.ownerColumn]?.text ?? "").trim())
    ) {
      throw new ValidationError("GRADUATE_NOT_FOUND");
    }
    const state = linkState(record, req.fields.email_main);
    if (state === "other") throw new ValidationError("GRADUATE_EMAIL_ADDED");

    store.beginMutation(changeId, owner, emailLinkIntent(plan));
    if (state === "linked") {
      log.info("registration_email_already_linked", { changeId, itemId: plan.alumniId });
    } else {
      try {
        await api.changeColumns(alumni.id, plan.alumniId, { email_main: plan.value });
      } catch (e) {
        if (e instanceof MondayRejectedError) {
          store.clearIntent(changeId, owner);
          throw e;
        }
        if (e instanceof MondayUncertainError || e instanceof MondayTransientError) {
          log.warn("mutation_outcome_uncertain", { changeId });
          const after = await api.getItem(plan.alumniId);
          if (!after || linkState(after, req.fields.email_main) !== "linked") {
            store.clearIntent(changeId, owner);
            throw new ValidationError("MUTATION_FAILED_NOT_APPLIED");
          }
        } else {
          throw e;
        }
      }
      log.info("registration_email_linked", { changeId, itemId: plan.alumniId });
    }
    // Known locally at once: a registration with this email right after is stopped even while the search lags.
    store.rememberRegistration(plan.alumniId, plan.idKey, plan.emailKey);
    if (extras.fill) await this.linkFillEmpty(changeId, owner, plan, record, extras.fill);
    if (extras.education) {
      store.beginMutation(changeId, owner, { ...emailLinkIntent(plan), stage: "education", education: createIntentOf(extras.education) });
      const educationId = await this.createStep(extras.education, changeId, owner);
      log.info("registration_link_education_created", { changeId, itemId: educationId });
    } else if (extras.educationSkipped === "existing") {
      log.info("link_education_skipped_existing", { changeId, itemId: plan.alumniId });
    } else if (extras.educationSkipped === "no_data") {
      log.info("link_education_skipped_no_data", { changeId });
    }
    store.setMutated(changeId, owner, null);
    return this.finalizeEmailLink(changeId, owner, subitemId, plan.nationalId);
  }

  /**
   * REGISTRATION_LINK_FILL_EMPTY: the request's values into the record's fields that are still empty (read right before
   * the email write); a field with any value is never written. A lost answer is checked by reading the record.
   */
  private async linkFillEmpty(
    changeId: string,
    owner: string,
    plan: EmailLinkPlan,
    record: MItem,
    fill: Record<string, LinkFillValue>,
  ): Promise<void> {
    const { api, store, log } = this.d;
    const values = linkFillValues(record, fill);
    const columns = Object.keys(values);
    if (columns.length === 0) return;
    store.beginMutation(changeId, owner, { ...emailLinkIntent(plan), stage: "fill" });
    try {
      await api.changeColumns(BOARDS.alumni.id, plan.alumniId, values);
    } catch (e) {
      if (e instanceof MondayRejectedError) {
        store.clearIntent(changeId, owner);
        throw e;
      }
      if (e instanceof MondayUncertainError || e instanceof MondayTransientError) {
        log.warn("mutation_outcome_uncertain", { changeId });
        const after = await api.getItem(plan.alumniId);
        const saved =
          !!after && columns.every((c) => comparableOfItem(fill[c]!.type, after.columns[c]) === fill[c]!.comparable);
        if (!saved) {
          store.clearIntent(changeId, owner);
          throw new ValidationError("MUTATION_FAILED_NOT_APPLIED");
        }
      } else {
        throw e;
      }
    }
    log.info("registration_link_fields_filled", { changeId, itemId: plan.alumniId, count: columns.length });
  }

  private async finalizeEmailLink(changeId: string, owner: string, subitemId: string, nationalId: string): Promise<Outcome> {
    await this.linkParentRequest(changeId, subitemId, nationalId);
    return this.finalize(changeId, owner, subitemId, null);
  }

  private async execute(plan: Plan, changeId: string, owner: string): Promise<string | null> {
    const { api, store } = this.d;
    if (plan.kind === "opt_out") {
      // One record at a time; each write is idempotent, so a crash/partial failure resumes safely.
      for (const id of plan.targets) {
        store.renew(changeId, owner);
        const item = await api.getItem(id); // re-verify right before touching it
        if (!item || item.boardId !== plan.boardId) throw new ManualReviewError("OPT_OUT_TARGET_UNREADABLE");
        if (item.state !== "active") continue;
        if ((item.columns[plan.ownerColumn]?.text ?? "").trim() !== plan.ownerValue)
          throw new ManualReviewError("OPT_OUT_OWNERSHIP_CHANGED");
        if (comparableOfItem("status", item.columns[plan.column]) === plan.label) continue;
        await api.changeColumns(plan.boardId, id, plan.values);
      }
      return null;
    }
    if (plan.kind === "update") {
      await api.changeColumns(plan.boardId, plan.itemId, plan.values);
      return null;
    }
    if (plan.kind === "create") {
      if (plan.existingId) {
        this.d.log.info("create_skipped_identical_exists", { itemId: plan.existingId, board: plan.boardId });
        return plan.existingId;
      }
      return api.createItem(plan.boardId, plan.name, plan.values);
    }
    await api.archiveItem(plan.itemId);
    return null;
  }

  private async finalize(
    changeId: string,
    owner: string,
    subitemId: string,
    resultItemId: string | null,
  ): Promise<Outcome> {
    const { store, log } = this.d;
    const extra = resultItemId ? { [SUB_COLS.targetRecordId]: resultItemId } : {};
    try {
      await this.setSync(subitemId, LABELS.syncDone, extra);
    } catch (e) {
      // Mutation is done and durably recorded; only the status write is pending. Retry later, never re-mutate.
      store.release(changeId, owner);
      log.warn("finalize_deferred", { changeId });
      throw new MondayTransientError("finalize status write failed");
    }
    store.finish(changeId, owner, "applied");
    log.info("change_applied", { changeId });
    // An earlier failure reason must not stay on a change that is now done (best effort).
    await this.writeReasonQuiet(subitemId, null);
    return { status: "applied", changeId };
  }
}
