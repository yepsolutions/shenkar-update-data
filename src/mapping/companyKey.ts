/**
 * Comparison key of a company name, for the companies board ("מפתח השוואה"). Pure; the View server keeps an identical
 * copy (same case table in its tests). Two names are the same company only when their keys are exactly equal; there is
 * never a fuzzy merge. Hebrew and English spellings of one company stay different keys.
 *
 * Steps: Unicode NFKC, lower case, Hebrew points and cantillation removed, quote marks and geresh/gershayim removed
 * (בע"מ = בע״מ = בעמ), other punctuation becomes a space, spaces around & and + dropped, spaces collapsed, then trailing
 * legal-form words removed (בעמ, ltd, limited, inc, llc, corp, gmbh, plc) as long as something remains.
 */
const MAQAF = /־/g;
const POINTS = /[֑-ֽֿ-ׇ]/g;
const QUOTES = /["'`´׳״‘’‚‛“”„‟′″]/g;
const OTHER = /[^\p{L}\p{N}&+]+/gu;
const LEGAL_SUFFIX = / (בעמ|ltd|limited|inc|llc|corp|gmbh|plc)$/;

export function companyKey(name: string | null | undefined): string {
  let s = String(name ?? "").normalize("NFKC").toLowerCase();
  s = s.replace(MAQAF, " ").replace(POINTS, "").replace(QUOTES, "");
  s = s.replace(OTHER, " ").replace(/\s*([&+])\s*/g, "$1").trim().replace(/\s+/g, " ");
  for (let m = LEGAL_SUFFIX.exec(s); m; m = LEGAL_SUFFIX.exec(s)) s = s.slice(0, m.index).trim();
  return s;
}

/** Display name as stored on the companies board: trimmed, inner spaces collapsed. */
export function companyDisplayName(name: string | null | undefined): string {
  return String(name ?? "").trim().replace(/\s+/g, " ");
}
