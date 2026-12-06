import type { Part } from "../shared/types";

// Article number search.
//
// Prototype limitation: all parts are fetched with GET /workshop/parts and
// searched in the browser. With a large catalogue (tens of thousands of
// articles, plus aliases and retired numbers) this means a large initial
// payload; a server-side search endpoint is needed before production.
//
// The backend decides what counts as the same number: it compares
// upper(btrim(number)) computed by PostgreSQL, and it rejects edge or
// special whitespace and invisible characters in stored numbers
// (backend/app/workshop/part_number_rules.py). This module only mirrors
// that comparison key for searching; the backend stays the authority and
// answers 409 when a number is taken.
//
// Performance: the keys of all parts are computed once per parts list
// (buildPartSearchIndex, memoized by the components), so a keystroke only
// normalizes the query and compares prepared strings.

/**
 * Comparison key for article numbers: trimmed and upper-cased.
 *
 * Mirrors PostgreSQL upper(), which maps each character on its own: a
 * character whose upper case is longer (e.g. "ß" -> "SS" in JavaScript)
 * is kept unchanged, exactly as the database does. Hyphens and internal
 * spaces are kept.
 */
// Surrogate halves: the string contains characters outside the BMP.
const ASTRAL = /[\uD800-\uDFFF]/;

export function normalizeArticleNumber(value: string): string {
  const trimmed = value.trim();
  const upper = trimmed.toUpperCase();

  // Fast path for strings without characters outside the BMP, where the
  // UTF-16 length equals the number of code points. No character has fewer
  // code points when upper-cased (checked for every code point), so an
  // unchanged length means no character expanded, and the whole-string
  // result equals the per-character rule. Outside the BMP the lengths can
  // hide an expansion (U+1DF95 becomes "SS"), so those strings take the
  // per-character path.
  if (upper.length === trimmed.length && !ASTRAL.test(trimmed)) return upper;

  return Array.from(trimmed, (char) => {
    const charUpper = char.toUpperCase();
    return Array.from(charUpper).length === 1 ? charUpper : char;
  }).join("");
}

export type PartMatch = {
  part: Part;
  // What matched: the primary number, an active alias, a barcode (exact
  // only) or the name.
  via: "primary" | "alias" | "barcode" | "name";
  // The alias or barcode that matched, when via is "alias" or "barcode".
  alias?: string;
  // The query equals the primary number or an alias (normalized).
  exact: boolean;
};

export type HistoricalMatch = {
  part: Part;
  // The retired number that matched.
  number: string;
  retiredAt: string;
  // The query equals the retired number (normalized).
  exact: boolean;
  // The part also matches the query actively and is listed among the
  // selectable matches. Only exact historical matches are reported for
  // such parts.
  active: boolean;
};

export type PartSearchResult = {
  // The normalized query; empty when nothing was searched for.
  needle: string;
  // Active matches, exact number matches first. Selectable.
  matches: PartMatch[];
  // Number of active matches before the limit.
  total: number;
  // Parts found only through a retired number. Never selectable.
  historical: HistoricalMatch[];
  // Number of historical matches before the limit.
  historicalTotal: number;
  // Number of parts with a retired number that equals the query, counted
  // whether or not the part also matches actively. Never counts a part
  // whose own active number or alias equals the query.
  historicalExact: number;
};

type IndexedNumber = { value: string; key: string };
type IndexedRetired = { number: string; retiredAt: string; key: string };

type IndexedPart = {
  part: Part;
  primary: string;
  aliases: IndexedNumber[];
  barcodes: IndexedNumber[];
  name: string;
  retired: IndexedRetired[];
};

// Prepared comparison keys for a parts list. Build it once per list (e.g.
// with useMemo) and reuse it for every query.
export type PartSearchIndex = readonly IndexedPart[];

export function buildPartSearchIndex(parts: Part[]): PartSearchIndex {
  return parts.map((part) => ({
    part,
    primary: normalizeArticleNumber(part.article_number),
    // Older backends do not send aliases or retired_numbers.
    aliases: (part.aliases ?? []).map((alias) => ({
      value: alias,
      key: normalizeArticleNumber(alias),
    })),
    // Barcodes are compared like article numbers (the backend's
    // normalized_code), but only as a whole: a few digits of an EAN code
    // would match far too many parts.
    barcodes: (part.barcodes ?? []).map((barcode) => ({
      value: barcode.code,
      key: normalizeArticleNumber(barcode.code),
    })),
    name: normalizeArticleNumber(part.name),
    retired: (part.retired_numbers ?? []).map((retired) => ({
      number: retired.number,
      retiredAt: retired.retired_at,
      key: normalizeArticleNumber(retired.number),
    })),
  }));
}

function activeMatch(entry: IndexedPart, needle: string): PartMatch | null {
  const { part } = entry;
  if (entry.primary === needle) return { part, via: "primary", exact: true };

  const exactAlias = entry.aliases.find((alias) => alias.key === needle);
  if (exactAlias) {
    return { part, via: "alias", alias: exactAlias.value, exact: true };
  }

  const barcode = entry.barcodes.find((item) => item.key === needle);
  if (barcode) return { part, via: "barcode", alias: barcode.value, exact: true };

  if (entry.primary.includes(needle)) return { part, via: "primary", exact: false };

  const partialAlias = entry.aliases.find((alias) => alias.key.includes(needle));
  if (partialAlias) {
    return { part, via: "alias", alias: partialAlias.value, exact: false };
  }

  if (entry.name.includes(needle)) return { part, via: "name", exact: false };

  return null;
}

// A retired number of the part that matches the query, or null.
//
// For a part that also matches actively (`active` set), only an exact
// match is reported: a partial historical match would only repeat a part
// that is already listed as selectable. An exact one is reported, because
// the number then has a history the user must see (e.g. it was this
// part's number before and now belongs to another part).
//
// A retired number that equals the part's own exact active match is
// ignored: the part holds that number now, so there is no conflict. (The
// backend already leaves such numbers out of retired_numbers.)
function historicalMatch(
  entry: IndexedPart,
  needle: string,
  active: PartMatch | null
): HistoricalMatch | null {
  if (active?.exact) return null;

  let partial: HistoricalMatch | null = null;

  for (const retired of entry.retired) {
    if (retired.key === needle) {
      return {
        part: entry.part,
        number: retired.number,
        retiredAt: retired.retiredAt,
        exact: true,
        active: active !== null,
      };
    }
    if (!active && !partial && retired.key.includes(needle)) {
      partial = {
        part: entry.part,
        number: retired.number,
        retiredAt: retired.retiredAt,
        exact: false,
        active: false,
      };
    }
  }

  return partial;
}

function exactFirst<T extends { exact: boolean }>(items: T[]): T[] {
  return [
    ...items.filter((item) => item.exact),
    ...items.filter((item) => !item.exact),
  ];
}

export function searchParts(
  index: PartSearchIndex,
  query: string,
  limit: number,
  historicalLimit = 5
): PartSearchResult {
  const needle = normalizeArticleNumber(query);

  if (!needle) {
    return {
      needle,
      matches: index
        .slice(0, limit)
        .map(({ part }) => ({ part, via: "primary", exact: false })),
      total: index.length,
      historical: [],
      historicalTotal: 0,
      historicalExact: 0,
    };
  }

  const active: PartMatch[] = [];
  const historical: HistoricalMatch[] = [];

  for (const entry of index) {
    const match = activeMatch(entry, needle);
    if (match) active.push(match);
    // Parts without retired numbers (most of them) skip this at once.
    if (entry.retired.length === 0) continue;
    const old = historicalMatch(entry, needle, match);
    if (old) historical.push(old);
  }

  return {
    needle,
    matches: exactFirst(active).slice(0, limit),
    total: active.length,
    historical: exactFirst(historical).slice(0, historicalLimit),
    historicalTotal: historical.length,
    historicalExact: historical.filter((match) => match.exact).length,
  };
}

/**
 * The part that Enter may select automatically, or null.
 *
 * Only an active match is ever returned; historical matches are never
 * selectable. Enter selects:
 * - the single part whose primary number or alias equals the query, or
 * - the single active match, when no number equals the query,
 * and only for a non-empty query that does not equal a retired number
 * (historicalExact): then the number has a history, for example it belonged
 * to another part before, and the user must choose explicitly. This holds
 * even when the part with the retired number also matches actively (its
 * new number contains the old one, e.g. P2-NEW for P2). A retired number
 * that only contains the query (e.g. FLT-10 for FLT-1) does not block
 * Enter, and neither does a part's own current number.
 */
export function partForEnter(result: PartSearchResult): PartMatch | null {
  if (!result.needle || result.historicalExact > 0) return null;

  const exact = result.matches.filter((match) => match.exact);
  if (exact.length === 1) return exact[0] ?? null;
  if (exact.length === 0 && result.total === 1) return result.matches[0] ?? null;

  return null;
}
