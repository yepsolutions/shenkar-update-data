/**
 * COMPANY_BOARD_SYNC: after an approved career change that set a company name is applied (בוצע), make sure the
 * companies board has that company (exact match on the comparison key; never a fuzzy merge).
 * ROLE_BOARD_SYNC: the same for the job title (job_title) and the roles board, with roleKey.
 * Best effort: never throws, never changes the outcome of the approval, logs no names.
 */
import type { MondayApi } from "../domain";
import type { Logger } from "../logger";
import { COMPANY_SOURCE_PORTAL, ROLE_SOURCE_PORTAL, type CompanyBoardSpec } from "../mapping/boards";
import { companyDisplayName, companyKey } from "../mapping/companyKey";
import { roleDisplayName, roleKey } from "../mapping/roleKey";
import type { ChangeRequest } from "../validation/change";

const RECENT_MAX = 1000;

/** The value an applied change wrote to this career column, or "" (other boards, other fields, deletes). */
export function careerValueOfChange(req: ChangeRequest, column: "company" | "job_title"): string {
  if (req.board.key !== "career") return "";
  if (req.op === "create") return req.fields[column] ?? "";
  if (req.op === "update" && req.kind === "single") return req.field === column ? req.newValue : "";
  if (req.op === "update" && req.kind === "grouped") return req.fields[column] ?? "";
  return "";
}

/** The company name an applied change wrote to the career board, or "" (other boards, other fields, deletes). */
export function companyOfChange(req: ChangeRequest): string {
  return careerValueOfChange(req, "company");
}

/** The job title an applied change wrote to the career board, or "" (other boards, other fields, deletes). */
export function roleOfChange(req: ChangeRequest): string {
  return careerValueOfChange(req, "job_title");
}

/** What differs between the companies and the roles board sync. Log event names carry no names or values. */
interface NameKind {
  column: "company" | "job_title";
  key: (name: string) => string;
  display: (name: string) => string;
  source: string;
  addedEvent: string;
  failedEvent: string;
}

const COMPANY_KIND: NameKind = {
  column: "company",
  key: companyKey,
  display: companyDisplayName,
  source: COMPANY_SOURCE_PORTAL,
  addedEvent: "company_added",
  failedEvent: "company_sync_failed",
};

const ROLE_KIND: NameKind = {
  column: "job_title",
  key: roleKey,
  display: roleDisplayName,
  source: ROLE_SOURCE_PORTAL,
  addedEvent: "role_added",
  failedEvent: "role_sync_failed",
};

/** One side list of names (companies or roles): add the name of an applied change when its key is new. */
class NameBoardSync {
  /** Keys known to be on the board (added or found here); skips the search for repeated names. */
  private readonly recent = new Set<string>();

  /** api: a separate client with short timeouts and few retries, so a slow side board never holds up the queue. */
  constructor(
    private readonly api: MondayApi,
    private readonly board: CompanyBoardSpec,
    private readonly log: Logger,
    private readonly kind: NameKind,
  ) {}

  /** Empty board id or key column = off (nothing is read or written). */
  get enabled(): boolean {
    return this.board.id !== "" && this.board.keyColumn !== "";
  }

  private remember(key: string) {
    if (this.recent.size >= RECENT_MAX) this.recent.delete(this.recent.values().next().value as string);
    this.recent.add(key);
  }

  /** Never throws. */
  async ensureQuiet(rawName: string): Promise<void> {
    try {
      if (!this.enabled) return;
      const name = this.kind.display(rawName);
      const key = this.kind.key(name);
      if (!key || this.recent.has(key)) return;
      const { id, keyColumn, sourceColumn } = this.board;
      const hits = await this.api.findItemsByColumn(id, keyColumn, key);
      const exists = hits.some(
        (i) => i.boardId === id && i.state === "active" && (i.columns[keyColumn]?.text ?? "").trim() === key,
      );
      if (!exists) {
        const values: Record<string, unknown> = { [keyColumn]: key };
        if (sourceColumn) values[sourceColumn] = this.kind.source;
        await this.api.createItem(id, name, values);
        this.log.info(this.kind.addedEvent);
      }
      this.remember(key);
    } catch (e) {
      this.log.warn(this.kind.failedEvent, { err: e as Error });
    }
  }

  /** Never throws: the company / job title of an applied change, if any. */
  async afterApplied(req: ChangeRequest): Promise<void> {
    let name = "";
    try {
      name = careerValueOfChange(req, this.kind.column);
    } catch {
      return;
    }
    if (name.trim()) await this.ensureQuiet(name);
  }
}

/** COMPANY_BOARD_SYNC: the companies board (COMPANIES). */
export class CompanySync extends NameBoardSync {
  constructor(api: MondayApi, board: CompanyBoardSpec, log: Logger) {
    super(api, board, log, COMPANY_KIND);
  }
}

/** ROLE_BOARD_SYNC: the roles board (ROLES), job_title with roleKey, source "פורטל". */
export class RoleSync extends NameBoardSync {
  constructor(api: MondayApi, board: CompanyBoardSpec, log: Logger) {
    super(api, board, log, ROLE_KIND);
  }
}
