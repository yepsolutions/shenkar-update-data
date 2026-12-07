import { describe, expect, it } from "vitest";
import { convertProposed, countryIndex, normText, resolveCountry } from "../src/mapping/convert";

/** The index as built before this fix (raw two-letter codes, withdrawn ones included), to compare against. */
function oldIndex(): Map<string, string> {
  const m = new Map<string, string>();
  const he = new Intl.DisplayNames(["he"], { type: "region" });
  const en = new Intl.DisplayNames(["en"], { type: "region" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      try {
        const h = he.of(code);
        const e = en.of(code);
        if (h && h !== code) m.set(normText(h), code);
        if (e && e !== code) m.set(normText(e).toLowerCase(), code);
      } catch {
        /* not a region */
      }
    }
  }
  return m;
}

// [Hebrew name, English name, withdrawn code the old index gave, current ISO code]
const FIXED: Array<[string, string, string, string]> = [
  ["צרפת", "France", "FX", "FR"],
  ["בריטניה", "United Kingdom", "UK", "GB"],
  ["רוסיה", "Russia", "SU", "RU"],
  ["סרביה", "Serbia", "YU", "RS"],
  ["קונגו - קינשאסה", "Congo - Kinshasa", "ZR", "CD"],
  ["בורקינה פאסו", "Burkina Faso", "HV", "BF"],
  ["בנין", "Benin", "DY", "BJ"],
  ["טימור-לסטה", "Timor-Leste", "TP", "TL"],
];

describe("country codes: current ISO 3166-1", () => {
  it.each(FIXED)("%s / %s give the current code", (heName, enName, _old, current) => {
    expect(resolveCountry(heName).code).toBe(current);
    expect(resolveCountry(enName).code).toBe(current);
    expect(resolveCountry(enName.toUpperCase()).code).toBe(current);
  });

  it("a code given directly: current ones unchanged, withdrawn ones lead to the current one", () => {
    expect(resolveCountry("FR").code).toBe("FR");
    expect(resolveCountry("il").code).toBe("IL");
    expect(resolveCountry("UK").code).toBe("GB");
    expect(resolveCountry("FX").code).toBe("FR");
    expect(() => resolveCountry("QQ")).toThrow();
  });

  it("the monday value carries the current code and its name", () => {
    expect(convertProposed("country", "צרפת", undefined, { phoneCountry: "IL" })).toEqual({
      monday: { countryCode: "FR", countryName: "France" },
      comparable: "FR",
    });
    expect(convertProposed("country", "בריטניה", undefined, { phoneCountry: "IL" }).comparable).toBe("GB");
  });

  it("guard: old and new index differ in exactly these 16 names, nothing else", () => {
    const before = oldIndex();
    const after = countryIndex();
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    const diffs = [...before.keys()]
      .filter((k) => before.get(k) !== after.get(k))
      .map((k) => `${k}: ${before.get(k)} -> ${after.get(k)}`)
      .sort();
    const expected = FIXED.flatMap(([h, e, old, cur]) => [`${normText(h)}: ${old} -> ${cur}`, `${e.toLowerCase()}: ${old} -> ${cur}`]).sort();
    expect(diffs).toEqual(expected);
  });
});
