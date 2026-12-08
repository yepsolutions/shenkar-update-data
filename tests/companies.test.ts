import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config";
import { CompanySync, companyOfChange } from "../src/execution/companySync";
import { createLogger, silentLogger, type Logger } from "../src/logger";
import { BOARDS, COMPANIES, REQUIRED_CONTROL_LABELS, boardById, type CompanyBoardSpec } from "../src/mapping/boards";
import { companyKey } from "../src/mapping/companyKey";
import { MondayTransientError } from "../src/errors";
import type { ChangeRequest } from "../src/validation/change";
import type { FakeMonday } from "./fakeMonday";
import { addSub, careerRecord, world, type World } from "./harness";

// ---- companyKey: the same case table is in the View server's tests (companyKey.test.ts) -------------------------
export const COMPANY_KEY_CASES: Array<[string, string]> = [
  ["Atera", "atera"],
  ["  Atera   Ltd. ", "atera"],
  ["ATERA LTD", "atera"],
  ["Atera, Inc.", "atera"],
  ["Atera Limited", "atera"],
  ["Atera Ltd Ltd", "atera"],
  ['אטרה בע"מ', "אטרה"],
  ["אטרה בע״מ", "אטרה"],
  ["אטרה בעמ", "אטרה"],
  ["אטרה בע”מ", "אטרה"],
  ["שֶׁנְקָר", "שנקר"],
  ["תל־אביב", "תל אביב"],
  ["  מכון   ויצמן ", "מכון ויצמן"],
  ["צ'יטה", "ציטה"],
  ["צ׳יטה", "ציטה"],
  ["O'Reilly", "oreilly"],
  ["H&M", "h&m"],
  ["H & M", "h&m"],
  ["Coca-Cola", "coca cola"],
  ["Coca Cola", "coca cola"],
  ["Wix.com", "wix com"],
  ["Google Israel Ltd.", "google israel"],
  ["IBM Corp.", "ibm"],
  ["Siemens GmbH", "siemens"],
  ["Acme LLC", "acme"],
  ["Ｓｈｅｎｋａｒ", "shenkar"],
  ["Ltd", "ltd"],
  ["בע״מ", "בעמ"],
  ["Studio 54", "studio 54"],
  ["", ""],
  ["   ", ""],
];

describe("companyKey", () => {
  it.each(COMPANY_KEY_CASES)("%j -> %j", (name, key) => {
    expect(companyKey(name)).toBe(key);
  });
  it("null / undefined give an empty key", () => {
    expect(companyKey(null)).toBe("");
    expect(companyKey(undefined)).toBe("");
  });
  it("Hebrew and English spellings are never merged", () => {
    expect(companyKey("אטרה")).not.toBe(companyKey("Atera"));
  });
  it("is idempotent", () => {
    for (const [name] of COMPANY_KEY_CASES) expect(companyKey(companyKey(name))).toBe(companyKey(name));
  });
});

// ---- the companies board in the apply service -------------------------------------------------------------------
const CB: CompanyBoardSpec = { id: "777", keyColumn: "text_key", sourceColumn: "text_source" };

function companiesBoard(fake: FakeMonday, spec: CompanyBoardSpec = CB) {
  fake.schemas[spec.id] = [
    { id: spec.keyColumn, type: "text" },
    { id: spec.sourceColumn, type: "text" },
  ];
}

function withCompanies(opts: { spec?: CompanyBoardSpec; log?: Logger } = {}): World {
  const spec = opts.spec ?? CB;
  return world({
    companySync: (fake) => {
      companiesBoard(fake, spec);
      return new CompanySync(fake, spec, opts.log ?? silentLogger);
    },
  });
}

const companyItems = (w: World) => [...w.fake.items.values()].filter((i) => i.boardId === CB.id);
const sync = (w: World, id: string) => w.fake.col(id, "color_mm90k1tq");

const createJob = (w: World, company: string, extra: Record<string, string> = {}) =>
  addSub(w, {
    board: "תעסוקה",
    op: "הוספה",
    field: "__new_record__",
    newValue: JSON.stringify({ schemaVersion: 1, fields: { company, job_title: "מעצבת", ...extra } }),
  });

describe("COMPANY_BOARD_SYNC: approved career changes add the company", () => {
  it("a created job with a company adds one item: name as written, key, source פורטל", async () => {
    const w = withCompanies();
    const s = createJob(w, "  Studio   ABC Ltd. ");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(sync(w, s)).toBe("בוצע");
    const items = companyItems(w);
    expect(items).toHaveLength(1);
    expect(items[0]!.name).toBe("Studio ABC Ltd.");
    expect(w.fake.col(items[0]!.id, "text_key")).toBe("studio abc");
    expect(w.fake.col(items[0]!.id, "text_source")).toBe("פורטל");
  });

  it("a single update of the company adds it", async () => {
    const w = withCompanies();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "company", existing: "Atera", newValue: "אטרה בע״מ", target: "400" });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(companyItems(w).map((i) => w.fake.col(i.id, "text_key"))).toEqual(["אטרה"]);
  });

  it("an existing key (other spelling) adds nothing", async () => {
    const w = withCompanies();
    w.fake.add(CB.id, "50", { text_key: "studio abc", text_source: "View" }, { name: "Studio ABC" });
    const s = createJob(w, "STUDIO ABC, Inc.");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(companyItems(w)).toHaveLength(1);
    expect(w.fake.mutations.filter((m) => m.kind === "create" && m.args.boardId === CB.id)).toHaveLength(0);
  });

  it("a key that only contains the searched key is not a match (exact compare)", async () => {
    const w = withCompanies();
    w.fake.add(CB.id, "50", { text_key: "studio abc design" }, { name: "Studio ABC Design" });
    const s = createJob(w, "Studio ABC");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(companyItems(w).map((i) => w.fake.col(i.id, "text_key")).sort()).toEqual(["studio abc", "studio abc design"]);
  });

  it("the same change processed again (repeated webhook) leaves one item", async () => {
    const w = withCompanies();
    const s = createJob(w, "Studio ABC");
    await w.exec.process(s);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped" });
    expect(companyItems(w)).toHaveLength(1);
  });

  it("two changes with the same company leave one item, also while monday's search lags", async () => {
    const w = withCompanies();
    w.fake.searchLag = true;
    const a = createJob(w, "Studio ABC", { job_title: "א" });
    const b = createJob(w, "studio abc", { job_title: "ב" });
    expect((await w.exec.process(a)).status).toBe("applied");
    expect((await w.exec.process(b)).status).toBe("applied");
    expect(companyItems(w)).toHaveLength(1);
  });

  it("a grouped update that carries company adds it (the portal sends none today; guard for later)", async () => {
    const w = withCompanies();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "__grouped_update__", target: "400", newValue: JSON.stringify({ fields: { company: "Grouped Co", job_title: "x" } }) });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(companyItems(w)).toHaveLength(1);
  });
});

describe("COMPANY_BOARD_SYNC guards", () => {
  it("switch off (no CompanySync): the companies board is never read or written; same writes as before", async () => {
    const run = async (on: boolean) => {
      const w = on ? withCompanies() : world();
      companiesBoard(w.fake);
      const find = vi.spyOn(w.fake, "findItemsByColumn");
      const s = createJob(w, "Studio ABC");
      const out = await w.exec.process(s);
      const companyReads = find.mock.calls.filter((c) => c[0] === CB.id).length;
      const other = w.fake.mutations.filter((m) => m.args.boardId !== CB.id).map((m) => ({ kind: m.kind, board: m.args.boardId, values: m.args.values }));
      return { out, companyReads, other, companies: companyItems(w).length };
    };
    const off = await run(false);
    const on = await run(true);
    expect(off.out.status).toBe("applied");
    expect(off.companyReads).toBe(0);
    expect(off.companies).toBe(0);
    expect(on.companies).toBe(1);
    // Everything except the companies board is identical with the switch on.
    expect(on.other).toEqual(off.other);
  });

  it("empty board id: nothing is read or written", async () => {
    const empty: CompanyBoardSpec = { id: "", keyColumn: "", sourceColumn: "" };
    const w = world({ companySync: (fake) => new CompanySync(fake, empty, silentLogger) });
    const find = vi.spyOn(w.fake, "findItemsByColumn");
    const s = createJob(w, "Studio ABC");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(find.mock.calls.filter((c) => c[0] === "")).toHaveLength(0);
    expect(w.fake.mutations.filter((m) => m.kind === "create").map((m) => m.args.boardId)).toEqual([BOARDS.career.id]);
  });

  it("a companies board failure leaves the approval בוצע (create refused, search failing)", async () => {
    for (const fail of ["create", "search"] as const) {
      const w = withCompanies();
      if (fail === "create")
        w.fake.hooks.before = (kind, args) => {
          if (kind === "create" && args.boardId === CB.id) throw new Error("boom");
        };
      else {
        const orig = w.fake.findItemsByColumn.bind(w.fake);
        w.fake.findItemsByColumn = async (b, c, v) => {
          if (b === CB.id) throw new MondayTransientError("monday read failed");
          return orig(b, c, v);
        };
      }
      const s = createJob(w, "Studio ABC");
      expect((await w.exec.process(s)).status).toBe("applied");
      expect(sync(w, s)).toBe("בוצע");
      expect(w.fake.col(s, "text_mm903ne6")).toBeNull();
      expect(companyItems(w)).toHaveLength(0);
      expect(w.store.get(w.fake.col(s, "text_mm90t835")!)?.state).toBe("applied");
    }
  });

  it("after a failure the next approval with that company tries again", async () => {
    const w = withCompanies();
    let failing = true;
    w.fake.hooks.before = (kind, args) => {
      if (failing && kind === "create" && args.boardId === CB.id) throw new Error("boom");
    };
    await w.exec.process(createJob(w, "Studio ABC", { job_title: "א" }));
    failing = false;
    await w.exec.process(createJob(w, "Studio ABC", { job_title: "ב" }));
    expect(companyItems(w)).toHaveLength(1);
  });

  it("rejected, failed, non-career and non-company changes add nothing", async () => {
    const w = withCompanies();
    careerRecord(w);
    const rejected = createJob(w, "Rejected Co");
    w.fake.items.get(rejected)!.columns.color_mm90s5mz!.text = "נדחה";
    await w.exec.process(rejected);
    // fails validation (unknown status label): nothing applied
    const failed = addSub(w, { board: "תעסוקה", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { company: "Failed Co", role_status: "לא קיים" } }) });
    expect((await w.exec.process(failed)).status).toBe("failed");
    const title = addSub(w, { board: "תעסוקה", op: "עדכון", field: "job_title", existing: "מעצבת", newValue: "מנהלת", target: "400" });
    expect((await w.exec.process(title)).status).toBe("applied");
    const edu = addSub(w, { board: "השכלה", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { degree_type: "תואר ראשון", end_year: "2020" } }) });
    expect((await w.exec.process(edu)).status).toBe("applied");
    const del = addSub(w, { board: "תעסוקה", op: "מחיקה", target: "400" });
    expect((await w.exec.process(del)).status).toBe("applied");
    expect(companyItems(w)).toHaveLength(0);
  });

  it("an emptied company (update to empty) adds nothing", async () => {
    const w = withCompanies();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "company", existing: "Atera", newValue: "", target: "400" });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(companyItems(w)).toHaveLength(0);
  });

  it("logs never contain the company name (success and failure)", async () => {
    const lines: string[] = [];
    const log = createLogger("debug", (l) => lines.push(l));
    const w = withCompanies({ log });
    await w.exec.process(createJob(w, "Secret Name Ltd", { job_title: "א" }));
    w.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === CB.id) throw new Error("Other Secret failed");
    };
    await w.exec.process(createJob(w, "Other Secret", { job_title: "ב" }));
    expect(lines.some((l) => l.includes("company_added"))).toBe(true);
    expect(lines.some((l) => l.includes("company_sync_failed"))).toBe(true);
    for (const l of lines) expect(l.toLowerCase()).not.toMatch(/secret/);
  });

  it("the shipped ids are the owner's board (5109637404) and its two text columns", () => {
    expect(COMPANIES).toEqual({ id: "5109637404", keyColumn: "text_mm9vm037", sourceColumn: "text_mm9v77x1" });
  });

  it("the companies board is not part of BOARDS or the required labels", () => {
    expect(Object.values(BOARDS).some((b) => [CB.id, COMPANIES.id].includes(b.id) || b.key === ("companies" as never))).toBe(false);
    expect(boardById(COMPANIES.id)).toBeUndefined();
    expect(boardById("")).toBeUndefined();
    expect(REQUIRED_CONTROL_LABELS.every((r) => r.boardId !== COMPANIES.id)).toBe(true);
  });

  it("companyOfChange: only career company values", () => {
    const base = { changeId: "c", subitemId: "s", parentId: "p", extReqId: "e", nationalId: "1", alumniName: "" };
    const r = (x: object) => ({ ...base, ...x }) as ChangeRequest;
    expect(companyOfChange(r({ board: BOARDS.career, op: "create", fields: { company: "A" } }))).toBe("A");
    expect(companyOfChange(r({ board: BOARDS.career, op: "create", fields: { job_title: "A" } }))).toBe("");
    expect(companyOfChange(r({ board: BOARDS.career, op: "update", kind: "single", field: "company", newValue: "B" }))).toBe("B");
    expect(companyOfChange(r({ board: BOARDS.career, op: "update", kind: "single", field: "job_title", newValue: "B" }))).toBe("");
    expect(companyOfChange(r({ board: BOARDS.career, op: "delete" }))).toBe("");
    expect(companyOfChange(r({ board: BOARDS.education, op: "create", fields: { company: "A" } }))).toBe("");
  });

  it("config: COMPANY_BOARD_SYNC on by default, \"false\" turns it off", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).COMPANY_BOARD_SYNC).toBe(true);
    expect(loadConfig({ ...base, COMPANY_BOARD_SYNC: "false" }).COMPANY_BOARD_SYNC).toBe(false);
    expect(() => loadConfig({ ...base, COMPANY_BOARD_SYNC: "nope" })).toThrow(/COMPANY_BOARD_SYNC/);
  });
});
