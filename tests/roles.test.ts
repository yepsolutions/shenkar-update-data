import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config";
import { CompanySync, RoleSync, companyOfChange, roleOfChange } from "../src/execution/companySync";
import { createLogger, silentLogger, type Logger } from "../src/logger";
import { BOARDS, COMPANIES, REQUIRED_CONTROL_LABELS, ROLES, boardById, type CompanyBoardSpec } from "../src/mapping/boards";
import { roleKey } from "../src/mapping/roleKey";
import { MondayTransientError } from "../src/errors";
import type { ChangeRequest } from "../src/validation/change";
import type { FakeMonday } from "./fakeMonday";
import { addSub, careerRecord, world, type World } from "./harness";

// ---- roleKey: the same case table is in the portal's and the View's tests (shared spec 39, item 7) ---------------------
export const ROLE_KEY_CASES: Array<[string, string]> = [
  // the six cases every app must have (brief 40)
  ["  מפתח/ת  Full-Stack ", "מפתח/ת full-stack"],
  ["מנכ״ל", "מנכל"],
  ["מְנַהֵל", "מנהל"],
  ["Developer", "developer"],
  ["developer ", "developer"],
  ["ראש צוות", "ראש צוות"],
  // the other quote marks of the spec: " ' ` and geresh ׳
  ['מנכ"ל', "מנכל"],
  ["מנכ'ל", "מנכל"],
  ["מנכ׳ל", "מנכל"],
  ["`QA`", "qa"],
  // a quote mark between spaces leaves one space (marks removed before spaces are collapsed)
  ['Head " of Design', "head of design"],
  // NFKC: full-width letters
  ["Ｄｅｖｅｌｏｐｅｒ", "developer"],
  // tabs and repeated spaces
  ["ראש\tצוות", "ראש צוות"],
  // no legal-form words removed (unlike companyKey), other punctuation kept
  ["Sales Ltd", "sales ltd"],
  ["Coca-Cola", "coca-cola"],
  ["UX/UI", "ux/ui"],
  ["Sr. Developer", "sr. developer"],
  // maqaf is punctuation, not a point: kept
  ["תל־אביב", "תל־אביב"],
  // typographic quotes are not in the spec's list: kept
  ["מנכ”ל", "מנכ”ל"],
  ["", ""],
  ["   ", ""],
];

describe("roleKey", () => {
  it.each(ROLE_KEY_CASES)("%j -> %j", (name, key) => {
    expect(roleKey(name)).toBe(key);
  });
  it("null / undefined give an empty key", () => {
    expect(roleKey(null)).toBe("");
    expect(roleKey(undefined)).toBe("");
  });
  it("is idempotent", () => {
    for (const [name] of ROLE_KEY_CASES) expect(roleKey(roleKey(name))).toBe(roleKey(name));
  });
  it("Hebrew and English spellings are never merged", () => {
    expect(roleKey("מפתח")).not.toBe(roleKey("Developer"));
  });
});

// ---- the roles board in the apply service --------------------------------------------------------------------------
const RB: CompanyBoardSpec = { id: "888", keyColumn: "text_rkey", sourceColumn: "text_rsource" };
const CB: CompanyBoardSpec = { id: "777", keyColumn: "text_key", sourceColumn: "text_source" };

function sideBoard(fake: FakeMonday, spec: CompanyBoardSpec) {
  fake.schemas[spec.id] = [
    { id: spec.keyColumn, type: "text" },
    { id: spec.sourceColumn, type: "text" },
  ];
}

function withRoles(opts: { spec?: CompanyBoardSpec; log?: Logger; companies?: boolean } = {}): World {
  const spec = opts.spec ?? RB;
  return world({
    roleSync: (fake) => {
      sideBoard(fake, spec);
      return new RoleSync(fake, spec, opts.log ?? silentLogger);
    },
    companySync: opts.companies
      ? (fake) => {
          sideBoard(fake, CB);
          return new CompanySync(fake, CB, silentLogger);
        }
      : undefined,
  });
}

const roleItems = (w: World) => [...w.fake.items.values()].filter((i) => i.boardId === RB.id);
const companyItems = (w: World) => [...w.fake.items.values()].filter((i) => i.boardId === CB.id);
const sync = (w: World, id: string) => w.fake.col(id, "color_mm90k1tq");

const createJob = (w: World, jobTitle: string, extra: Record<string, string> = {}) =>
  addSub(w, {
    board: "תעסוקה",
    op: "הוספה",
    field: "__new_record__",
    newValue: JSON.stringify({ schemaVersion: 1, fields: { company: "Studio ABC", job_title: jobTitle, ...extra } }),
  });

describe("ROLE_BOARD_SYNC: approved career changes add the job title", () => {
  it("a created job with a title adds one item: name as written (spaces tidied), key, source פורטל", async () => {
    const w = withRoles();
    const s = createJob(w, "  מפתח/ת  Full-Stack ");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(sync(w, s)).toBe("בוצע");
    const items = roleItems(w);
    expect(items).toHaveLength(1);
    expect(items[0]!.name).toBe("מפתח/ת Full-Stack");
    expect(w.fake.col(items[0]!.id, "text_rkey")).toBe("מפתח/ת full-stack");
    expect(w.fake.col(items[0]!.id, "text_rsource")).toBe("פורטל");
  });

  it("a single update of the job title adds it", async () => {
    const w = withRoles();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "job_title", existing: "מעצבת", newValue: "מנכ״ל", target: "400" });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(roleItems(w).map((i) => w.fake.col(i.id, "text_rkey"))).toEqual(["מנכל"]);
  });

  it("an existing key (other spelling) adds nothing", async () => {
    const w = withRoles();
    w.fake.add(RB.id, "60", { text_rkey: "מנכל", text_rsource: "View" }, { name: 'מנכ"ל' });
    const s = createJob(w, "מנכ״ל");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(roleItems(w)).toHaveLength(1);
    expect(w.fake.mutations.filter((m) => m.kind === "create" && m.args.boardId === RB.id)).toHaveLength(0);
  });

  it("a key that only contains the searched key is not a match (exact compare)", async () => {
    const w = withRoles();
    w.fake.add(RB.id, "60", { text_rkey: "developer team lead" }, { name: "Developer Team Lead" });
    const s = createJob(w, "Developer");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(roleItems(w).map((i) => w.fake.col(i.id, "text_rkey")).sort()).toEqual(["developer", "developer team lead"]);
  });

  it("no legal-form stripping: 'Sales Ltd' and 'Sales' are two roles", async () => {
    const w = withRoles();
    await w.exec.process(createJob(w, "Sales Ltd"));
    await w.exec.process(createJob(w, "Sales"));
    expect(roleItems(w).map((i) => w.fake.col(i.id, "text_rkey")).sort()).toEqual(["sales", "sales ltd"]);
  });

  it("the same change processed again (repeated webhook) leaves one item", async () => {
    const w = withRoles();
    const s = createJob(w, "Developer");
    await w.exec.process(s);
    expect(await w.exec.process(s)).toMatchObject({ status: "skipped" });
    expect(roleItems(w)).toHaveLength(1);
  });

  it("two changes with the same title leave one item, also while monday's search lags", async () => {
    const w = withRoles();
    w.fake.searchLag = true;
    const a = createJob(w, "Developer", { company: "A" });
    const b = createJob(w, "developer ", { company: "B" });
    expect((await w.exec.process(a)).status).toBe("applied");
    expect((await w.exec.process(b)).status).toBe("applied");
    expect(roleItems(w)).toHaveLength(1);
  });

  it("a grouped update that carries job_title adds it (guard for later)", async () => {
    const w = withRoles();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "__grouped_update__", target: "400", newValue: JSON.stringify({ fields: { company: "x", job_title: "ראש צוות" } }) });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(roleItems(w)).toHaveLength(1);
  });

  it("with both switches on, one created job adds its company and its role, each to its own board", async () => {
    const w = withRoles({ companies: true });
    const s = createJob(w, "Developer", { company: "Studio ABC" });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(companyItems(w).map((i) => w.fake.col(i.id, "text_key"))).toEqual(["studio abc"]);
    expect(roleItems(w).map((i) => w.fake.col(i.id, "text_rkey"))).toEqual(["developer"]);
  });
});

describe("ROLE_BOARD_SYNC guards", () => {
  it("switch off (no RoleSync): the roles board is never read or written; same writes as before", async () => {
    const run = async (on: boolean) => {
      const w = on ? withRoles() : world();
      sideBoard(w.fake, RB);
      const find = vi.spyOn(w.fake, "findItemsByColumn");
      const s = createJob(w, "Developer");
      const out = await w.exec.process(s);
      const roleReads = find.mock.calls.filter((c) => c[0] === RB.id).length;
      const other = w.fake.mutations.filter((m) => m.args.boardId !== RB.id).map((m) => ({ kind: m.kind, board: m.args.boardId, values: m.args.values }));
      return { out, roleReads, other, roles: roleItems(w).length };
    };
    const off = await run(false);
    const on = await run(true);
    expect(off.out.status).toBe("applied");
    expect(off.roleReads).toBe(0);
    expect(off.roles).toBe(0);
    expect(on.roles).toBe(1);
    expect(on.other).toEqual(off.other);
  });

  it("roles off, companies on: the companies board behaves exactly as before (the role switch is separate)", async () => {
    const run = async (roles: boolean) => {
      const w = world({
        companySync: (fake) => {
          sideBoard(fake, CB);
          return new CompanySync(fake, CB, silentLogger);
        },
        roleSync: roles
          ? (fake) => {
              sideBoard(fake, RB);
              return new RoleSync(fake, RB, silentLogger);
            }
          : undefined,
      });
      await w.exec.process(createJob(w, "Developer", { company: "Studio ABC" }));
      return w.fake.mutations.filter((m) => m.args.boardId !== RB.id).map((m) => ({ kind: m.kind, board: m.args.boardId, values: m.args.values }));
    };
    expect(await run(true)).toEqual(await run(false));
  });

  it("empty board id: nothing is read or written", async () => {
    const empty: CompanyBoardSpec = { id: "", keyColumn: "", sourceColumn: "" };
    const w = world({ roleSync: (fake) => new RoleSync(fake, empty, silentLogger) });
    const find = vi.spyOn(w.fake, "findItemsByColumn");
    const s = createJob(w, "Developer");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(find.mock.calls.filter((c) => c[0] === "")).toHaveLength(0);
    expect(w.fake.mutations.filter((m) => m.kind === "create").map((m) => m.args.boardId)).toEqual([BOARDS.career.id]);
  });

  it("a roles board failure leaves the approval בוצע and the company still added (create refused, search failing)", async () => {
    for (const fail of ["create", "search"] as const) {
      const w = withRoles({ companies: true });
      if (fail === "create")
        w.fake.hooks.before = (kind, args) => {
          if (kind === "create" && args.boardId === RB.id) throw new Error("boom");
        };
      else {
        const orig = w.fake.findItemsByColumn.bind(w.fake);
        w.fake.findItemsByColumn = async (b, c, v) => {
          if (b === RB.id) throw new MondayTransientError("monday read failed");
          return orig(b, c, v);
        };
      }
      const s = createJob(w, "Developer");
      expect((await w.exec.process(s)).status).toBe("applied");
      expect(sync(w, s)).toBe("בוצע");
      expect(w.fake.col(s, "text_mm903ne6")).toBeNull();
      expect(roleItems(w)).toHaveLength(0);
      expect(companyItems(w)).toHaveLength(1);
      expect(w.store.get(w.fake.col(s, "text_mm90t835")!)?.state).toBe("applied");
    }
  });

  it("after a failure the next approval with that title tries again", async () => {
    const w = withRoles();
    let failing = true;
    w.fake.hooks.before = (kind, args) => {
      if (failing && kind === "create" && args.boardId === RB.id) throw new Error("boom");
    };
    await w.exec.process(createJob(w, "Developer", { company: "A" }));
    failing = false;
    await w.exec.process(createJob(w, "Developer", { company: "B" }));
    expect(roleItems(w)).toHaveLength(1);
  });

  it("rejected, failed, non-career and non-title changes add nothing", async () => {
    const w = withRoles();
    careerRecord(w);
    const rejected = createJob(w, "Rejected Role");
    w.fake.items.get(rejected)!.columns.color_mm90s5mz!.text = "נדחה";
    await w.exec.process(rejected);
    const failed = addSub(w, { board: "תעסוקה", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { job_title: "Failed Role", role_status: "לא קיים" } }) });
    expect((await w.exec.process(failed)).status).toBe("failed");
    const company = addSub(w, { board: "תעסוקה", op: "עדכון", field: "company", existing: "Atera", newValue: "Other Co", target: "400" });
    expect((await w.exec.process(company)).status).toBe("applied");
    const edu = addSub(w, { board: "השכלה", op: "הוספה", field: "__new_record__", newValue: JSON.stringify({ schemaVersion: 1, fields: { degree_type: "תואר ראשון", end_year: "2020" } }) });
    expect((await w.exec.process(edu)).status).toBe("applied");
    const del = addSub(w, { board: "תעסוקה", op: "מחיקה", target: "400" });
    expect((await w.exec.process(del)).status).toBe("applied");
    expect(roleItems(w)).toHaveLength(0);
  });

  it("an emptied job title (update to empty) adds nothing", async () => {
    const w = withRoles();
    careerRecord(w);
    const s = addSub(w, { board: "תעסוקה", op: "עדכון", field: "job_title", existing: "מעצבת", newValue: "", target: "400" });
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(roleItems(w)).toHaveLength(0);
  });

  it("logs never contain the job title (success and failure)", async () => {
    const lines: string[] = [];
    const log = createLogger("debug", (l) => lines.push(l));
    const w = withRoles({ log });
    await w.exec.process(createJob(w, "Secret Role", { company: "A" }));
    w.fake.hooks.before = (kind, args) => {
      if (kind === "create" && args.boardId === RB.id) throw new Error("Other Secret failed");
    };
    await w.exec.process(createJob(w, "Other Secret", { company: "B" }));
    expect(lines.some((l) => l.includes("role_added"))).toBe(true);
    expect(lines.some((l) => l.includes("role_sync_failed"))).toBe(true);
    for (const l of lines) expect(l.toLowerCase()).not.toMatch(/secret/);
  });

  it("the shipped ids are the owner's roles board (5109765930) and its two text columns", () => {
    expect(ROLES).toEqual({ id: "5109765930", keyColumn: "text_mm9wb0kr", sourceColumn: "text_mm9w8zfh" });
    expect(ROLES.id).not.toBe(COMPANIES.id);
  });

  it("the roles board is not part of BOARDS or the required labels", () => {
    expect(Object.values(BOARDS).some((b) => [RB.id, ROLES.id].includes(b.id))).toBe(false);
    expect(boardById(ROLES.id)).toBeUndefined();
    expect(REQUIRED_CONTROL_LABELS.every((r) => r.boardId !== ROLES.id)).toBe(true);
  });

  it("roleOfChange: only career job_title values; companyOfChange unchanged", () => {
    const base = { changeId: "c", subitemId: "s", parentId: "p", extReqId: "e", nationalId: "1", alumniName: "" };
    const r = (x: object) => ({ ...base, ...x }) as ChangeRequest;
    expect(roleOfChange(r({ board: BOARDS.career, op: "create", fields: { job_title: "A" } }))).toBe("A");
    expect(roleOfChange(r({ board: BOARDS.career, op: "create", fields: { company: "A" } }))).toBe("");
    expect(roleOfChange(r({ board: BOARDS.career, op: "update", kind: "single", field: "job_title", newValue: "B" }))).toBe("B");
    expect(roleOfChange(r({ board: BOARDS.career, op: "update", kind: "single", field: "company", newValue: "B" }))).toBe("");
    expect(roleOfChange(r({ board: BOARDS.career, op: "update", kind: "grouped", fields: { job_title: "G" } }))).toBe("G");
    expect(roleOfChange(r({ board: BOARDS.career, op: "delete" }))).toBe("");
    expect(roleOfChange(r({ board: BOARDS.education, op: "create", fields: { job_title: "A" } }))).toBe("");
    expect(companyOfChange(r({ board: BOARDS.career, op: "create", fields: { company: "A", job_title: "B" } }))).toBe("A");
  });

  it("config: ROLE_BOARD_SYNC on by default, \"false\" turns it off, separate from COMPANY_BOARD_SYNC", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).ROLE_BOARD_SYNC).toBe(true);
    expect(loadConfig({ ...base, ROLE_BOARD_SYNC: "false" }).ROLE_BOARD_SYNC).toBe(false);
    expect(loadConfig({ ...base, ROLE_BOARD_SYNC: "false" }).COMPANY_BOARD_SYNC).toBe(true);
    expect(loadConfig({ ...base, COMPANY_BOARD_SYNC: "false" }).ROLE_BOARD_SYNC).toBe(true);
    expect(() => loadConfig({ ...base, ROLE_BOARD_SYNC: "nope" })).toThrow(/ROLE_BOARD_SYNC/);
  });
});
