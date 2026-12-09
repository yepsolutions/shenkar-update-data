/**
 * Comparison key of a job title, for the roles board ("מפתח השוואה"). Pure; the portal and the View keep an identical copy
 * (same case table in their tests: shared spec 39, item 7). Two titles are the same role only when their keys are exactly
 * equal; there is never a fuzzy merge.
 *
 * Steps: Unicode NFKC, Hebrew points (niqqud and cantillation, the same range as companyKey) removed, the quote marks
 * ״ ׳ " ' ` removed, lower case, then trimmed and inner spaces collapsed to one. Unlike companyKey, other punctuation
 * (/ - . ,) is kept and no legal-form words are removed.
 */
const POINTS = /[֑-ֽֿ-ׇ]/g;
const QUOTES = /[״׳"'`]/g;

export function roleKey(name: string | null | undefined): string {
  return String(name ?? "")
    .normalize("NFKC")
    .replace(POINTS, "")
    .replace(QUOTES, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

/** Display name as stored on the roles board: trimmed, inner spaces collapsed. */
export function roleDisplayName(name: string | null | undefined): string {
  return String(name ?? "").trim().replace(/\s+/g, " ");
}
