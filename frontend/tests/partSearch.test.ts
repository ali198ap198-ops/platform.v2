// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  buildPartSearchIndex,
  normalizeArticleNumber,
  partForEnter,
  searchParts as searchIndex,
} from "../src/workshop/partSearch.ts";
import type { Part } from "../src/workshop/types.ts";

// The components build the index once per parts list (useMemo); the tests
// build it per call.
function searchParts(parts: Part[], query: string, limit: number) {
  return searchIndex(buildPartSearchIndex(parts), query, limit);
}

let nextId = 0;

function part(
  articleNumber: string,
  options: Partial<Pick<Part, "name" | "aliases" | "retired_numbers">> = {}
): Part {
  nextId += 1;
  return {
    id: `part-${nextId}`,
    article_number: articleNumber,
    name: options.name ?? "Filter",
    description: null,
    stock_quantity: 5,
    created_at: "2026-11-01T10:00:00Z",
    unit: "st",
    whole_units: true,
    unit_price: "0.00",
    purchase_price: null,
    min_level: null,
    below_minimum: false,
    default_location_id: null,
    location: null,
    needs_count: false,
    stock_balances: [],
    has_image: false,
    image_file: null,
    barcodes: [],
    aliases: options.aliases ?? [],
    retired_numbers: options.retired_numbers ?? [],
  };
}

const RETIRED_AT = "2026-11-20T09:30:00Z";

describe("normalizeArticleNumber (mirrors upper(btrim()))", () => {
  it("trims the edges and upper-cases", () => {
    assert.equal(normalizeArticleNumber("  abc-1 "), "ABC-1");
  });

  it("keeps hyphens and internal spaces", () => {
    assert.equal(normalizeArticleNumber("a 1-b"), "A 1-B");
    assert.notEqual(normalizeArticleNumber("A-1"), normalizeArticleNumber("A1"));
    assert.notEqual(normalizeArticleNumber("A 1"), normalizeArticleNumber("A1"));
  });

  it("keeps characters whose upper case is longer, like PostgreSQL", () => {
    // JavaScript would give "STRASSE"; PostgreSQL keeps ß.
    assert.equal(normalizeArticleNumber("straße"), "STRAßE");
    assert.equal(normalizeArticleNumber("åäö-ø"), "ÅÄÖ-Ø");
  });

  it("gives the same result on the fast and the per-character path", () => {
    // Reference: the per-character rule applied to every string.
    const reference = (value: string) =>
      Array.from(value.trim(), (char) => {
        const upper = char.toUpperCase();
        return Array.from(upper).length === 1 ? upper : char;
      }).join("");

    for (const value of [
      "abc-1", " lev 5501-b ", "Å-1 ø", "straße-ß", "ᾀ-1", "ǆ ſ ı µ ς",
      "\u{10428}-x", "ﬀ-ok", "123", "",
      // Outside the BMP, upper-cases to "SS" with the same UTF-16 length.
      "a-\u{1DF95}",
    ]) {
      assert.equal(normalizeArticleNumber(value), reference(value), value);
    }
  });
});

describe("searchParts", () => {
  it("finds a part by an active alias and says so", () => {
    const filter = part("A-1", { aliases: ["SUP-99"] });
    const result = searchParts([part("B-1"), filter], "sup-99", 8);

    assert.equal(result.total, 1);
    assert.equal(result.matches[0]?.part, filter);
    assert.equal(result.matches[0]?.via, "alias");
    assert.equal(result.matches[0]?.alias, "SUP-99");
    assert.equal(result.matches[0]?.exact, true);
  });

  it("puts exact number matches first", () => {
    const longer = part("A-10");
    const exact = part("A-1");
    const result = searchParts([longer, exact], "a-1", 8);

    assert.deepEqual(result.matches.map((m) => m.part), [exact, longer]);
  });

  it("returns retired numbers only as historical matches", () => {
    const old = part("NEW-1", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    const result = searchParts([old], "old-1", 8);

    assert.equal(result.total, 0);
    assert.deepEqual(result.matches, []);
    assert.equal(result.historicalTotal, 1);
    assert.equal(result.historical[0]?.part, old);
    assert.equal(result.historical[0]?.number, "OLD-1");
    assert.equal(result.historical[0]?.retiredAt, RETIRED_AT);
  });

  it("does not repeat an actively matched part for a partial historical match", () => {
    const both = part("OLD-10", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    // "OLD-" is contained in both OLD-10 (active) and OLD-1 (retired).
    const result = searchParts([both], "old-", 8);

    assert.equal(result.total, 1);
    assert.equal(result.historicalTotal, 0);
  });

  it("reports an exact retired number although the part also matches actively", () => {
    const both = part("OLD-10", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    const result = searchParts([both], "old-1", 8);

    assert.equal(result.total, 1);
    assert.equal(result.historicalExact, 1);
    assert.equal(result.historical[0]?.part, both);
    assert.equal(result.historical[0]?.exact, true);
    assert.equal(result.historical[0]?.active, true);
  });

  it("returns all parts (limited) for an empty query", () => {
    const parts = [part("A"), part("B"), part("C")];
    const result = searchParts(parts, "   ", 2);

    assert.equal(result.total, 3);
    assert.equal(result.matches.length, 2);
    assert.deepEqual(result.historical, []);
  });

  it("reports when nothing matches", () => {
    const result = searchParts([part("A-1")], "zzz", 8);
    assert.equal(result.total, 0);
    assert.equal(result.historicalTotal, 0);
  });
});

describe("partForEnter", () => {
  it("selects the single exact number match among several", () => {
    const exact = part("A-1");
    const result = searchParts([part("A-10"), exact, part("A-11")], "A-1", 8);

    assert.equal(partForEnter(result)?.part, exact);
  });

  it("selects an exact alias match", () => {
    const filter = part("A-1", { aliases: ["OLD-LABEL"] });
    const result = searchParts([filter, part("OLD-LABEL-2")], "old-label", 8);

    assert.equal(partForEnter(result)?.part, filter);
  });

  it("selects the single active match when nothing is exact", () => {
    const only = part("XYZ-123");
    assert.equal(partForEnter(searchParts([only], "yz-1", 8))?.part, only);
  });

  it("never selects a historical match", () => {
    const old = part("NEW-1", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    assert.equal(partForEnter(searchParts([old], "OLD-1", 8)), null);
  });

  it("does not auto-select when the number was used by another part before", () => {
    // OLD-1 was retired on part A and is now part B's primary number.
    const previous = part("A-2", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    const current = part("OLD-1");
    const result = searchParts([previous, current], "old-1", 8);

    assert.equal(result.matches[0]?.part, current);
    assert.equal(result.historical[0]?.part, previous);
    assert.equal(partForEnter(result), null);
  });

  it("does not select when several parts match without an exact one", () => {
    const result = searchParts([part("A-10"), part("A-11")], "A-1", 8);
    assert.equal(partForEnter(result), null);
  });

  it("does not select on an empty query", () => {
    assert.equal(partForEnter(searchParts([part("A-1")], "", 8)), null);
  });
});

describe("regressions", () => {
  it("Enter selects an exact active match although another part's retired number contains the query", () => {
    // FLT-1 is active on A; FLT-10 is retired on B (a partial match only).
    const exact = part("FLT-1");
    const other = part("BRK-9", {
      retired_numbers: [{ number: "FLT-10", retired_at: RETIRED_AT }],
    });
    const result = searchParts([exact, other], "flt-1", 8);

    assert.equal(result.historicalTotal, 1);
    assert.equal(result.historical[0]?.exact, false);
    assert.equal(result.historicalExact, 0);
    assert.equal(partForEnter(result)?.part, exact);
  });

  it("Enter selects the single active match when historical matches are partial only", () => {
    const only = part("XYZ-123");
    const other = part("BRK-9", {
      retired_numbers: [{ number: "XYZ-1234", retired_at: RETIRED_AT }],
    });

    assert.equal(partForEnter(searchParts([only, other], "xyz-12", 8))?.part, only);
  });

  it("Enter selects nothing when the query equals a retired number of another part", () => {
    const active = part("OLD-1X");
    const previous = part("A-2", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    const result = searchParts([active, previous], "old-1", 8);

    // One active (partial) match, and an exact historical match elsewhere.
    assert.equal(result.total, 1);
    assert.equal(result.historicalExact, 1);
    assert.equal(partForEnter(result), null);
  });

  it("Enter never selects a part found only through an exact retired number", () => {
    const old = part("NEW-1", {
      retired_numbers: [{ number: "OLD-1", retired_at: RETIRED_AT }],
    });
    const result = searchParts([old], "old-1", 8);

    assert.equal(result.total, 0);
    assert.equal(result.historicalExact, 1);
    assert.equal(partForEnter(result), null);
  });
});

describe("exact retired numbers on actively matching parts", () => {
  // Found in the integration test against the migrated copy: A had P2,
  // now has P2-NEW; P2 was reused as the primary number of B.
  function reusedScenario() {
    const previous = part("MIGTEST-P2-NEW", {
      retired_numbers: [{ number: "MIGTEST-P2", retired_at: RETIRED_AT }],
    });
    const current = part("MIGTEST-P2");
    return { previous, current, parts: [previous, current] };
  }

  it("identifies an exact retired number that was reused by another part", () => {
    const { previous, current, parts } = reusedScenario();
    const result = searchParts(parts, "migtest-p2", 8);

    // Both parts are selectable: B exactly, A through its new number.
    assert.deepEqual(result.matches.map((m) => m.part), [current, previous]);
    assert.equal(result.historicalExact, 1);
    assert.equal(result.historical.length, 1);
    assert.equal(result.historical[0]?.part, previous);
    assert.equal(result.historical[0]?.number, "MIGTEST-P2");
    assert.equal(result.historical[0]?.active, true);
    // The history must be seen: Enter does not pick B automatically.
    assert.equal(partForEnter(result), null);
  });

  it("blocks Enter when the retired number is a substring of the part's new number", () => {
    // No other part: the query equals A's old number, which its new number
    // contains. A matches only partially, and only through history exactly.
    const previous = part("FLT-7-NEW", {
      retired_numbers: [{ number: "FLT-7", retired_at: RETIRED_AT }],
    });
    const result = searchParts([previous, part("BRK-1")], "flt-7", 8);

    assert.equal(result.total, 1);
    assert.equal(result.matches[0]?.exact, false);
    assert.equal(result.historicalExact, 1);
    assert.equal(partForEnter(result), null);
    // The new number itself is selected normally.
    assert.equal(partForEnter(searchParts([previous], "flt-7-new", 8))?.part, previous);
  });

  it("selects a normal exact active match without a historical conflict", () => {
    const exact = part("ABC-5", {
      aliases: ["SUP-5"],
      retired_numbers: [{ number: "ABC-4", retired_at: RETIRED_AT }],
    });
    const other = part("ABC-50", {
      retired_numbers: [{ number: "ABC-500", retired_at: RETIRED_AT }],
    });
    const parts = [other, exact];

    for (const query of ["abc-5", "sup-5"]) {
      const result = searchParts(parts, query, 8);
      assert.equal(result.historicalExact, 0, query);
      assert.equal(partForEnter(result)?.part, exact, query);
    }
  });

  it("does not let a part's own current number count as a conflict", () => {
    // Defensive: an older or inconsistent response might list the part's
    // own current number as retired too (e.g. after a case-only change).
    const self = part("CASE-1", {
      retired_numbers: [{ number: "case-1", retired_at: RETIRED_AT }],
    });
    const result = searchParts([self], "CASE-1", 8);

    assert.equal(result.historicalExact, 0);
    assert.deepEqual(result.historical, []);
    assert.equal(partForEnter(result)?.part, self);
  });

  it("handles several active and historical matches at once", () => {
    const reusedOn = part("X-1"); // active exact
    const formerOwner = part("X-1-B", {
      retired_numbers: [{ number: "X-1", retired_at: RETIRED_AT }],
    }); // active partial + exact historical
    const partialOnly = part("Y-9", {
      retired_numbers: [{ number: "X-10", retired_at: RETIRED_AT }],
    }); // historical partial only
    const longer = part("X-12", {
      retired_numbers: [{ number: "X-123", retired_at: RETIRED_AT }],
    }); // active partial, partial history not repeated
    const unrelated = part("Z-1");
    const result = searchParts(
      [partialOnly, longer, formerOwner, unrelated, reusedOn],
      "x-1",
      8
    );

    assert.equal(result.total, 3);
    assert.equal(result.matches[0]?.part, reusedOn);
    assert.equal(result.matches[0]?.exact, true);
    assert.deepEqual(
      new Set(result.matches.slice(1).map((m) => m.part)),
      new Set([formerOwner, longer])
    );
    // Exact historical first, then partial; longer is not repeated.
    assert.deepEqual(
      result.historical.map((h) => [h.part, h.exact, h.active]),
      [
        [formerOwner, true, true],
        [partialOnly, false, false],
      ]
    );
    assert.equal(result.historicalTotal, 2);
    assert.equal(result.historicalExact, 1);
    assert.equal(partForEnter(result), null);

    // Without the exact historical conflict, Enter picks the exact match.
    const withoutConflict = searchParts([partialOnly, longer, unrelated, reusedOn], "x-1", 8);
    assert.equal(withoutConflict.historicalExact, 0);
    assert.equal(partForEnter(withoutConflict)?.part, reusedOn);
  });
});

describe("older backend without aliases and retired_numbers", () => {
  // Shape of GET /workshop/parts before the number history existed.
  const legacy = {
    id: "legacy-1",
    article_number: "A-1",
    name: "Filter",
    description: null,
    stock_quantity: 5,
    created_at: "2026-11-01T10:00:00Z",
  } as Part;

  it("builds an index and searches without crashing", () => {
    const result = searchParts([legacy, part("B-1")], "a-1", 8);

    assert.equal(result.total, 1);
    assert.equal(result.matches[0]?.part, legacy);
    assert.equal(result.historicalTotal, 0);
    assert.equal(partForEnter(result)?.part, legacy);
  });

  it("finds by name and returns everything for an empty query", () => {
    assert.equal(searchParts([legacy], "filt", 8).total, 1);
    assert.equal(searchParts([legacy], "", 8).total, 1);
  });
});
