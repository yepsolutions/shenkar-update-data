import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { MondayIncompleteError, MondayRejectedError, MondayUncertainError } from "../src/errors";
import { Executor } from "../src/execution/executor";
import { deriveApplicationStatus, deriveApplicationStatusV2, syncParentOnce } from "../src/execution/parentStatus";
import { createLogger, silentLogger } from "../src/logger";
import { BOARDS, PARENT_BOARD_ID, SUBITEM_BOARD_ID } from "../src/mapping/boards";
import { Store } from "../src/store/store";
import { NID, PARENT, addSub, careerRecord, world, type World } from "./harness";

const A = "מאושר";
const R = "נדחה";
const P = "ממתין לאישור";
const NOT = "טרם בוצע";
const RUN = "בתהליך";
const DONE = "בוצע";
const FAIL = "נכשל";
const d2 = (...subs: Array<[string, string]>) => deriveApplicationStatusV2(subs.map(([decision, sync]) => ({ decision, sync })));

const parentStatus = (w: World) => w.fake.col(PARENT, "color_mm9085gm");
const upd = (w: World, nv: string, decision = A, target = "400") =>
  addSub(w, { board: "תעסוקה", op: "עדכון", field: "company", existing: "Atera", newValue: nv, target, decision });
const setDecision = (w: World, id: string, label: string) => (w.fake.items.get(id)!.columns.color_mm90s5mz!.text = label);
/** The owner adds the label נכשל to the live parent column. */
const addFailedLabel = (w: World) => {
  const col = w.fake.schemas[PARENT_BOARD_ID]!.find((c) => c.id === "color_mm9085gm")!;
  col.labels = [...col.labels!, { id: 99, label: "נכשל" }];
};
const v2World = (opts: Parameters<typeof world>[0] = {}) => {
  const w = world(opts);
  addFailedLabel(w);
  careerRecord(w);
  return w;
};

describe("deriveApplicationStatusV2 (PARENT_STATUS_RULE_V2)", () => {
  it("1. no subitems ⇒ טרם הוחל", () => {
    expect(d2()).toBe("טרם הוחל");
  });
  it("2. an approved change queued or running (empty, טרם בוצע, בתהליך) ⇒ בתהליך, before anything else", () => {
    expect(d2([A, NOT])).toBe("בתהליך");
    expect(d2([A, ""])).toBe("בתהליך");
    expect(d2([A, RUN])).toBe("בתהליך");
    expect(d2([A, FAIL], [A, NOT])).toBe("בתהליך");
    expect(d2([A, NOT], [P, NOT])).toBe("בתהליך");
  });
  it("3. else an approved change failed ⇒ נכשל (also while others still wait for a decision)", () => {
    expect(d2([A, FAIL])).toBe("נכשל");
    expect(d2([A, FAIL], [A, DONE], [R, DONE])).toBe("נכשל");
    expect(d2([A, FAIL], [P, NOT])).toBe("נכשל");
  });
  it("4. else a change without a final decision ⇒ טרם הוחל (nothing is running)", () => {
    expect(d2([P, NOT])).toBe("טרם הוחל");
    expect(d2([A, DONE], [P, NOT])).toBe("טרם הוחל");
    expect(d2([R, DONE], [P, NOT])).toBe("טרם הוחל");
    expect(d2(["", NOT])).toBe("טרם הוחל");
    expect(d2([P, DONE])).toBe("טרם הוחל");
  });
  it("5. else ⇒ הושלם (every approved one בוצע; rejected ones count as done)", () => {
    expect(d2([A, DONE])).toBe("הושלם");
    expect(d2([A, DONE], [R, DONE])).toBe("הושלם");
    expect(d2([R, DONE], [R, DONE])).toBe("הושלם");
  });
  it("matches an independent oracle for every combination of up to 3 subitems", () => {
    const decisions = [A, R, P, ""];
    const syncs = [NOT, RUN, DONE, FAIL, ""];
    const items: Array<[string, string]> = decisions.flatMap((x) => syncs.map((y) => [x, y] as [string, string]));
    const oracle = (cur: Array<[string, string]>) => {
      if (cur.length === 0) return "טרם הוחל";
      const ap = cur.filter(([x]) => x === A).map(([, y]) => y);
      if (ap.some((y) => [NOT, RUN, ""].includes(y))) return "בתהליך";
      if (ap.includes(FAIL)) return "נכשל";
      if (cur.some(([x]) => x !== A && x !== R)) return "טרם הוחל";
      return "הושלם";
    };
    let n = 0;
    const rec = (cur: Array<[string, string]>) => {
      expect(d2(...cur)).toBe(oracle(cur));
      n++;
      if (cur.length < 3) for (const it of items) rec([...cur, it]);
    };
    rec([]);
    expect(n).toBe(1 + 20 + 400 + 8000);
  });
  it("the previous rule is unchanged (guard)", () => {
    const d1 = (...subs: Array<[string, string]>) => deriveApplicationStatus(subs.map(([decision, sync]) => ({ decision, sync })));
    expect(d1([A, FAIL])).toBe("בתהליך");
    expect(d1([A, DONE], [P, NOT])).toBe("בתהליך");
    expect(d1([A, NOT])).toBe("טרם הוחל");
  });
});

describe("parent status with PARENT_STATUS_RULE_V2 (on by default)", () => {
  it("a failed change ⇒ נכשל; the retry that succeeds ⇒ הושלם", async () => {
    const w = v2World();
    const bad = upd(w, "B", A, "999");
    expect(await w.exec.process(bad)).toMatchObject({ status: "failed", code: "TARGET_NOT_FOUND" });
    expect(parentStatus(w)).toBe("נכשל");
    w.fake.add(BOARDS.career.id, "999", { alumni_id: NID, company: "x" });
    expect((await w.exec.process(bad)).status).toBe("applied");
    expect(parentStatus(w)).toBe("הושלם");
  });

  it("switch off: the same failure leaves the parent בתהליך, as before (guard)", async () => {
    const w = v2World({ parentStatusRuleV2: false });
    const bad = upd(w, "B", A, "999");
    await w.exec.process(bad);
    expect(parentStatus(w)).toBe("בתהליך");
  });

  it.each([
    ["monday refuses the write", "MONDAY_REJECTED_ColumnValueException", "failed"],
    ["search incomplete", "MONDAY_SEARCH_INCOMPLETE", "failed"],
    ["lost answer, outcome ambiguous", "RECONCILE_AMBIGUOUS", "manual_review"],
  ])("every failure code refreshes the parent: %s ⇒ נכשל", async (_n, code, status) => {
    const w = v2World();
    const s = upd(w, "B");
    if (code === "MONDAY_SEARCH_INCOMPLETE") {
      w.fake.findItemsByColumn = async () => {
        throw new MondayIncompleteError("no page");
      };
    } else {
      w.fake.hooks.before = (kind, args) => {
        if (kind !== "change" || args.boardId !== BOARDS.career.id) return;
        if (code === "RECONCILE_AMBIGUOUS") {
          w.fake.items.get("400")!.columns.company!.text = "third value"; // neither the old nor the new value
          throw new MondayUncertainError("timeout");
        }
        throw new MondayRejectedError("ColumnValueException");
      };
    }
    expect(await w.exec.process(s)).toMatchObject({ status, code });
    expect(w.fake.col(s, "color_mm90k1tq")).toBe("נכשל");
    expect(parentStatus(w)).toBe("נכשל");
  });

  it("one change done, the others still wait for a decision ⇒ טרם הוחל; deciding the rest ⇒ הושלם", async () => {
    const w = v2World();
    const a = upd(w, "A");
    const b = upd(w, "B", P);
    const c = upd(w, "C", P);
    expect((await w.exec.process(a)).status).toBe("applied");
    expect(parentStatus(w)).toBe("טרם הוחל");
    setDecision(w, b, R);
    w.store.enqueue(b, PARENT, "parent");
    await w.worker.drain();
    expect(parentStatus(w)).toBe("טרם הוחל");
    setDecision(w, c, R);
    w.store.enqueue(c, PARENT, "parent");
    await w.worker.drain();
    expect(parentStatus(w)).toBe("הושלם");
  });

  it("one rejected, the rest pending ⇒ טרם הוחל (nothing approved or running)", async () => {
    const w = v2World();
    const a = upd(w, "A", P);
    upd(w, "B", P);
    setDecision(w, a, R);
    w.store.enqueue(a, PARENT, "parent");
    await w.worker.drain();
    expect(parentStatus(w)).toBe("טרם הוחל");
  });

  it("approved but not started yet ⇒ בתהליך (queued); while executing ⇒ בתהליך; done ⇒ הושלם", async () => {
    const w = v2World();
    const a = upd(w, "A");
    upd(w, "B", P);
    expect(await syncParentOnce(w.fake, PARENT, undefined, { ruleV2: true })).toBe("בתהליך");
    let seen: string | null = null;
    w.fake.hooks.before = (_k, args) => {
      if (args.boardId === BOARDS.career.id) seen = parentStatus(w);
    };
    await w.exec.process(a);
    expect(seen).toBe("בתהליך");
    expect(parentStatus(w)).toBe("טרם הוחל"); // B still waits for a decision
  });

  it("a failed change and another one still queued ⇒ בתהליך until the queued one ends, then נכשל", async () => {
    const w = v2World();
    const bad = upd(w, "B", A, "999");
    const ok = upd(w, "A");
    await w.exec.process(bad);
    expect(parentStatus(w)).toBe("בתהליך"); // ok is approved and not done yet
    await w.exec.process(ok);
    expect(parentStatus(w)).toBe("נכשל");
  });

  it("a decision reset (back to pending, or cleared) after everything was done ⇒ טרם הוחל", async () => {
    for (const reset of [P, ""]) {
      const w = v2World();
      const a = upd(w, "A");
      await w.exec.process(a);
      expect(parentStatus(w)).toBe("הושלם");
      setDecision(w, a, reset);
      w.store.enqueue(a, PARENT, "parent");
      await w.worker.drain();
      expect(parentStatus(w)).toBe("טרם הוחל");
    }
  });

  it("only the application-status column is written; decisions and the reviewer's status are never touched", async () => {
    const w = v2World();
    const bad = upd(w, "B", A, "999");
    upd(w, "R", R);
    await w.exec.process(bad);
    for (const m of w.fake.mutations) {
      if (m.kind !== "change") continue;
      expect(Object.keys(m.args.values)).not.toContain("color_mm90s5mz");
      if (m.args.boardId === PARENT_BOARD_ID) expect(Object.keys(m.args.values)).toEqual(["color_mm9085gm"]);
    }
    expect(w.fake.col(PARENT, "req_status")).toBe("ממתין לטיפול");
  });

  it("rejected subitems are still backfilled to בוצע (unchanged)", async () => {
    const w = v2World();
    const r = upd(w, "R", R);
    await syncParentOnce(w.fake, PARENT, undefined, { ruleV2: true });
    expect(w.fake.col(r, "color_mm90k1tq")).toBe("בוצע");
    expect(parentStatus(w)).toBe("הושלם");
  });
});

describe("the label נכשל missing on the live column", () => {
  it("writes בתהליך, logs parent_status_label_fallback without request content, does not throw or stay dirty", async () => {
    const lines: string[] = [];
    const w = world({}); // the fake parent column has no נכשל label, like the live board today
    careerRecord(w);
    const bad = upd(w, "B", A, "999");
    const exec = new Executor({ ...(w.exec as any).d, log: createLogger("debug", (l) => lines.push(l)) });
    expect(await exec.process(bad)).toMatchObject({ status: "failed" });
    expect(parentStatus(w)).toBe("בתהליך");
    expect(w.store.dirtyParents()).toEqual([]);
    const fallback = lines.filter((l) => l.includes("parent_status_label_fallback"));
    expect(fallback).toHaveLength(1);
    expect(JSON.parse(fallback[0]!)).toMatchObject({ level: "warn", parentId: PARENT, wanted: "failed", used: "running" });
    expect(lines.join("\n")).not.toContain(NID);
    expect(lines.join("\n")).not.toContain("דנה");
  });

  it("other labels behave as before: a missing הושלם still throws and leaves the parent dirty", async () => {
    const w = world({});
    w.fake.schemas[PARENT_BOARD_ID]!.find((c) => c.id === "color_mm9085gm")!.labels = [{ id: 1, label: "טרם הוחל" }];
    careerRecord(w);
    const s = upd(w, "A");
    expect((await w.exec.process(s)).status).toBe("applied");
    expect(w.store.dirtyParents()).toEqual([PARENT]);
    await expect(syncParentOnce(w.fake, PARENT, undefined, { ruleV2: true })).rejects.toThrow("PARENT_STATUS_LABEL_MISSING");
  });
});

describe("webhook: a cleared decision", () => {
  const TOKEN = "t".repeat(32);
  const send = async (extra: Record<string, string>) => {
    const config = loadConfig({ MONDAY_API_TOKEN: "x".repeat(20), WEBHOOK_TOKEN: TOKEN, ...extra });
    const store = new Store(":memory:");
    const app = createApp({ store, log: silentLogger, config });
    const r = await request(app)
      .post(`/handle-approval?token=${TOKEN}`)
      .send({ event: { boardId: Number(SUBITEM_BOARD_ID), pulseId: 3354695148, parentItemId: 3354687615, columnId: "color_mm90s5mz", value: null } });
    return { r, store };
  };

  it("on: enqueues a parent refresh", async () => {
    const { r, store } = await send({});
    expect(r.body.parentRefresh).toBe(true);
    expect((store.db.prepare("SELECT kind FROM jobs").get() as { kind: string }).kind).toBe("parent");
  });

  it("off: ignored, as before", async () => {
    const { r, store } = await send({ PARENT_STATUS_RULE_V2: "false" });
    expect(r.body.ignored).toBe("unsupported_decision");
    expect(store.pendingJobCount()).toBe(0);
  });
});

describe("config PARENT_STATUS_RULE_V2", () => {
  it("on by default, \"false\" turns it off, anything else is refused", () => {
    const base = { MONDAY_API_TOKEN: "x".repeat(20) };
    expect(loadConfig(base).PARENT_STATUS_RULE_V2).toBe(true);
    expect(loadConfig({ ...base, PARENT_STATUS_RULE_V2: "" }).PARENT_STATUS_RULE_V2).toBe(true);
    expect(loadConfig({ ...base, PARENT_STATUS_RULE_V2: "false" }).PARENT_STATUS_RULE_V2).toBe(false);
    expect(() => loadConfig({ ...base, PARENT_STATUS_RULE_V2: "off" })).toThrow(/PARENT_STATUS_RULE_V2/);
  });
});
