/**
 * COMPANY_BOARD_SYNC: after an approved career change that set a company name is applied (בוצע), make sure the
 * companies board has that company (exact match on the comparison key; never a fuzzy merge).
 * Best effort: never throws, never changes the outcome of the approval, logs no names.
 */
import type { MondayApi } from "../domain";
import type { Logger } from "../logger";
import { COMPANY_SOURCE_PORTAL, type CompanyBoardSpec } from "../mapping/boards";
import { companyDisplayName, companyKey } from "../mapping/companyKey";
import type { ChangeRequest } from "../validation/change";

const RECENT_MAX = 1000;

/** The company name an applied change wrote to the career board, or "" (other boards, other fields, deletes). */
export function companyOfChange(req: ChangeRequest): string {
  if (req.board.key !== "career") return "";
  if (req.op === "create") return req.fields.company ?? "";
  if (req.op === "update" && req.kind === "single") return req.field === "company" ? req.newValue : "";
  if (req.op === "update" && req.kind === "grouped") return req.fields.company ?? "";
  return "";
}

export class CompanySync {
  /** Keys known to be on the board (added or found here); skips the search for repeated names. */
  private readonly recent = new Set<string>();

  /** api: a separate client with short timeouts and few retries, so a slow companies board never holds up the queue. */
  constructor(
    private readonly api: MondayApi,
    private readonly board: CompanyBoardSpec,
    private readonly log: Logger,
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
      const name = companyDisplayName(rawName);
      const key = companyKey(name);
      if (!key || this.recent.has(key)) return;
      const { id, keyColumn, sourceColumn } = this.board;
      const hits = await this.api.findItemsByColumn(id, keyColumn, key);
      const exists = hits.some(
        (i) => i.boardId === id && i.state === "active" && (i.columns[keyColumn]?.text ?? "").trim() === key,
      );
      if (!exists) {
        const values: Record<string, unknown> = { [keyColumn]: key };
        if (sourceColumn) values[sourceColumn] = COMPANY_SOURCE_PORTAL;
        await this.api.createItem(id, name, values);
        this.log.info("company_added");
      }
      this.remember(key);
    } catch (e) {
      this.log.warn("company_sync_failed", { err: e as Error });
    }
  }

  /** Never throws: the company of an applied change, if any. */
  async afterApplied(req: ChangeRequest): Promise<void> {
    let name = "";
    try {
      name = companyOfChange(req);
    } catch {
      return;
    }
    if (name.trim()) await this.ensureQuiet(name);
  }
}
