// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addToDraft,
  approvalBlock,
  countedProgress,
  deviation,
  deviationNote,
  draftAmount,
  draftMode,
  draftNumber,
  filterCounts,
  filterLines,
  groupByPlace,
  isDeviation,
  lineEntry,
  walkOrder,
  withDraftMode,
  approvalConfirmation,
  countLocations,
  countedBy,
  defaultCountName,
  draftProblem,
  formatValue,
  linesAt,
  locationsInScope,
  mergeLines,
  movedSinceText,
  noneDraft,
  parseCount,
  pendingEntries,
  pendingFromDrafts,
  progressText,
  stepDraft,
  totalWithPending,
  withSavedLines,
  withoutSaved,
  otherCounters,
  readQuickScan,
  sortLines,
  writeQuickScan,
} from "../src/warehouse/stockCounts.ts";
import { translateBackendMessage } from "../src/shared/messages.ts";
import { isOwnCount } from "../src/warehouse/reviewConfirmation.ts";
import { describeEntry, type AuditEntry } from "../src/admin/auditLog.ts";
import type { StockCountDetail, StockCountEntry, StockCountLine } from "../src/shared/types.ts";

function entry(round: number, quantity: number, email: string): StockCountEntry {
  return {
    id: `${email}-${round}-${quantity}`,
    round,
    quantity,
    comment: null,
    user_id: email,
    user_email: email,
    created_at: "2026-12-05T10:00:00Z",
  };
}

function line(id: string, fields: Partial<StockCountLine> = {}): StockCountLine {
  return {
    id,
    part_id: `part-${id}`,
    article_number: `A-${id}`,
    part_name: "Filter",
    unit: "st",
    whole_units: true,
    tracking: "none",
    location_id: "hylla",
    location_code: "14B",
    lot_id: null,
    lot_number: null,
    lot_best_before: null,
    round: 1,
    found: false,
    recount: false,
    reason: null,
    note: null,
    counted: null,
    expected: null,
    difference: null,
    purchase_price: null,
    difference_value: null,
    moved_since: null,
    entries: [],
    ...fields,
  };
}

function detail(fields: Partial<StockCountDetail> = {}): StockCountDetail {
  return {
    id: "c1",
    name: "Inventering 2026-12-05",
    kind: "full",
    blind: false,
    location_id: null,
    status: "review",
    notes: null,
    created_by: "u1",
    created_at: "2026-12-05T08:00:00Z",
    submitted_by: "u2",
    submitted_at: "2026-12-05T09:00:00Z",
    approved_by: null,
    approved_at: null,
    cancelled_by: null,
    cancelled_at: null,
    line_count: 2,
    counted_count: 2,
    open_unknown_count: 0,
    shows_expected: true,
    counted_by_you: false,
    difference_value: "0.00",
    lines: [],
    unknowns: [],
    ...fields,
  };
}

describe("starting a count", () => {
  it("names a count after its kind and the day", () => {
    assert.equal(defaultCountName("full", "2026-12-05"), "Inventering 2026-12-05");
    assert.equal(defaultCountName("rolling", "2026-12-05"), "Rullande inventering 2026-12-05");
    assert.equal(defaultCountName("flagged", "2026-12-05"), "Flaggade artiklar 2026-12-05");
  });

  it("covers a location and everything in it", () => {
    const locations = [
      { id: "lager", parent_id: null },
      { id: "zon", parent_id: "lager" },
      { id: "hylla", parent_id: "zon" },
      { id: "fack", parent_id: "hylla" },
      { id: "bil", parent_id: null },
    ];
    assert.deepEqual(locationsInScope(locations, "zon").map((l) => l.id), ["zon", "hylla", "fack"]);
    assert.equal(locationsInScope(locations, null).length, 5);
  });

  it("shows progress", () => {
    assert.equal(progressText({ line_count: 10, counted_count: 4 }), "4 av 10 räknade");
  });
});

describe("counting with plus and minus", () => {
  const counted = line("a", { counted: 3 });
  const fresh = line("b");
  const serial = line("s", { tracking: "serial" });
  const litres = line("l", { whole_units: false, unit: "l" });

  it("reads typed amounts, corrections and decimals", () => {
    assert.equal(parseCount("3", counted), 3);
    assert.equal(parseCount("-1", counted), -1);
    assert.equal(parseCount("2,5", litres), 2.5);
    assert.equal(parseCount("2,5", counted), null);
    assert.equal(parseCount("", counted), null);
    assert.equal(parseCount("abc", counted), null);
  });

  it("steps up and down but never below zero in total", () => {
    let drafts = stepDraft({}, counted, -1);
    assert.equal(drafts.a, "-1");
    drafts = stepDraft(stepDraft(drafts, counted, -1), counted, -1);
    assert.equal(drafts.a, "-3");
    assert.equal(stepDraft(drafts, counted, -1), drafts);
    assert.equal(stepDraft({}, fresh, -1).b, undefined);
    assert.equal(stepDraft({ b: "2" }, fresh, 1).b, "3");
  });

  it("counts a serial number as one at most", () => {
    const one = stepDraft({}, serial, 1);
    assert.equal(one.s, "1");
    assert.equal(stepDraft(one, serial, 1), one);
    assert.equal(draftProblem({ s: "2" }, serial), "Ett serienummer är en enhet: räkna 1 om det finns, annars 0.");
  });

  it("explains an amount that cannot be saved", () => {
    assert.equal(draftProblem({ a: "1,5" }, counted), "Ange ett heltal.");
    assert.equal(draftProblem({ a: "-4" }, counted), "Det räknade kan inte bli mindre än noll.");
    assert.equal(draftProblem({ l: "1,2345" }, litres), "Ange ett tal med högst tre decimaler.");
    assert.equal(draftProblem({ a: "" }, counted), "");
  });

  it("records none here only on a line not counted yet", () => {
    assert.equal(noneDraft({}, fresh).b, "0");
    assert.deepEqual(noneDraft({}, counted), {});
  });

  it("saves the amounts typed, and a zero only where nothing was counted", () => {
    const lines = [counted, fresh, line("c", { counted: 1 })];
    const pending = pendingFromDrafts({ a: "2", b: "0", c: "0", x: "5" }, lines);
    assert.deepEqual(pending, { a: 2, b: 0, c: 0 });
    assert.deepEqual(pendingEntries(lines, pending), [
      { line_id: "a", quantity: 2 },
      { line_id: "b", quantity: 0 },
    ]);
    assert.equal(totalWithPending(counted, pending), 5);
    assert.deepEqual(withoutSaved({ a: "2", b: "0" }, ["a"]), { b: "0" });
  });
});

describe("the lines of a count", () => {
  it("groups the lines by location with how many are counted", () => {
    const lines = [
      line("a", { location_id: "bil", location_code: "BIL-1" }),
      line("b", { counted: 2 }),
      line("c"),
    ];
    assert.deepEqual(countLocations(lines), [
      { location_id: "hylla", location_code: "14B", lines: 2, counted: 1 },
      { location_id: "bil", location_code: "BIL-1", lines: 1, counted: 0 },
    ]);
  });

  it("lists what is left to count first", () => {
    const lines = [
      line("a", { article_number: "A-1", counted: 1 }),
      line("b", { article_number: "B-1" }),
      line("c", { article_number: "A-2" }),
      line("d", { location_id: "bil" }),
    ];
    assert.deepEqual(linesAt(lines, "hylla").map((l) => l.id), ["c", "b", "a"]);
  });

  it("takes the saved lines from the server, found goods included", () => {
    const before = [line("a"), line("b")];
    const merged = mergeLines(before, [line("b", { counted: 4 }), line("n", { found: true, counted: 1 })]);
    assert.deepEqual(merged.map((l) => [l.id, l.counted]), [["a", null], ["b", 4], ["n", 1]]);

    const after = withSavedLines(detail({ lines: before, line_count: 2, counted_count: 0 }), [
      line("b", { counted: 4, difference_value: "-120.00" }),
    ]);
    assert.equal(after.counted_count, 1);
    assert.equal(after.counted_by_you, true);
    assert.equal(after.difference_value, "-120.00");
  });

  it("names who counted the current round", () => {
    const recounted = line("a", {
      round: 2,
      entries: [entry(1, 3, "lager@demo.se"), entry(2, 2, "sara@demo.se"), entry(2, 1, "sara@demo.se")],
    });
    assert.deepEqual(countedBy(recounted), ["sara@demo.se"]);
  });

  it("writes values in kronor with sign", () => {
    assert.equal(formatValue("-240.5"), "-240,50 kr");
    assert.equal(formatValue("12"), "+12,00 kr");
    assert.equal(formatValue("0.00"), "0,00 kr");
    assert.equal(formatValue("-1250"), "-1 250,00 kr");
  });

  it("tells how much moved while the line was counted", () => {
    assert.equal(movedSinceText({ moved_since: -2, unit: "st" }), "-2 st flyttat sedan räkningen");
    assert.equal(movedSinceText({ moved_since: 0, unit: "st" }), "");
    assert.equal(movedSinceText({ moved_since: null, unit: "st" }), "");
  });
});

describe("approving a count", () => {
  it("is for an administrator who did not count, once all is counted and resolved", () => {
    assert.equal(approvalBlock(detail(), true), "");
    assert.match(approvalBlock(detail(), false), /administratör/);
    assert.match(approvalBlock(detail({ status: "counting" }), true), /inte skickad/);
    assert.equal(
      approvalBlock(detail({ counted_by_you: true }), true),
      "Du har räknat i inventeringen. Någon annan måste godkänna den.",
    );
    assert.match(approvalBlock(detail({ open_unknown_count: 2 }), true), /^2 okända varor/);
    assert.equal(approvalBlock(detail({ counted_count: 1 }), true), "1 rader är inte räknade.");
  });

  it("says what changes in stock", () => {
    const count = detail({
      lines: [line("a", { difference: -2 }), line("b", { difference: 0 }), line("c", { difference: 1 })],
      difference_value: "-240.00",
    });
    assert.equal(
      approvalConfirmation(count),
      "Godkänn Inventering 2026-12-05? 2 saldon justeras i lagret. Värdet av differenserna är -240,00 kr (inköpspris). " +
        "Flaggor för inventering tas bort på det som räknats. Beslutet kan inte ångras.",
    );
    assert.match(approvalConfirmation(detail({ lines: [line("a", { difference: 0 })] })), /Inga saldon ändras\./);
  });

  it("keeps a single count from being approved by whoever registered it", () => {
    assert.equal(isOwnCount({ created_by: "u1" }, "u1"), true);
    assert.equal(isOwnCount({ created_by: null }, "u1"), false);
  });
});

describe("stock count messages in Swedish", () => {
  it("translates the fixed and the counted messages", () => {
    assert.equal(
      translateBackendMessage("You counted in this count. Someone else must approve it."),
      "Du har räknat i inventeringen. Någon annan måste godkänna den.",
    );
    assert.equal(
      translateBackendMessage("3 lines are not counted yet. Count them (0 if none are there)."),
      "3 rader är inte räknade än. Räkna dem (0 om inget finns där).",
    );
    assert.equal(
      translateBackendMessage("2 unknown items are not linked to a part or dismissed yet"),
      "2 okända varor är inte kopplade till en artikel eller avfärdade än.",
    );
    assert.match(
      translateBackendMessage(
        "The stock of 1 lines was counted again or got batch or serial numbers after it was counted here. Send them for a recount.",
      ),
      /^Saldot på 1 rader har räknats/,
    );
    assert.equal(
      translateBackendMessage('The stock is being counted in the stock count "Hylla 14B". Count it there.'),
      'Saldot räknas i inventeringen "Hylla 14B". Räkna det där.',
    );
  });
});

describe("stock counts in the audit log", () => {
  const audit = (action: string, details: Record<string, unknown>): AuditEntry => ({
    id: "e1",
    created_at: "2026-12-05T10:00:00Z",
    tenant_id: "t1",
    actor_id: "u1",
    actor_email: "admin@demo.se",
    action,
    entity_type: "stock_count",
    entity_id: "c1",
    details,
    request_id: null,
  });

  it("describes approval, recount and cancellation", () => {
    assert.equal(
      describeEntry(audit("stock_count.approved", { name: "Vår", lines: 12, adjusted: 3, value: "-240.00" })),
      "Godkände inventeringen Vår: 12 rader, 3 saldon justerade (-240,00 kr)",
    );
    assert.equal(
      describeEntry(audit("stock_count.approved", { name: "Vår", lines: 2, adjusted: 1, value: "0.00" })),
      "Godkände inventeringen Vår: 2 rader, 1 saldo justerade",
    );
    assert.equal(
      describeEntry(audit("stock_count.recount_requested", { name: "Vår", lines: 2 })),
      "Skickade 2 rader i inventeringen Vår på omräkning",
    );
    assert.equal(describeEntry(audit("stock_count.cancelled", { name: "Vår" })), "Avbröt inventeringen Vår");
  });
});

describe("adding to or replacing what is already counted", () => {
  const counted = line("a", { counted: 5 });
  const fresh = line("b");
  const serial = line("s", { tracking: "serial", counted: 1 });

  it("adds by default: a second box of the same part adds to the count", () => {
    assert.equal(draftMode({ a: "3" }, "a"), "add");
    assert.equal(draftMode({}, "a"), "add");
    assert.equal(draftAmount("3", counted), 3);
    assert.deepEqual(lineEntry({ a: "3" }, counted), { line_id: "a", quantity: 3 });
    assert.deepEqual(pendingEntries([counted], pendingFromDrafts({ a: "3" }, [counted])), [{ line_id: "a", quantity: 3 }]);
  });

  it("replaces the total: saves the difference to what is counted", () => {
    const drafts = withDraftMode({ a: "8" }, counted, "replace");
    assert.equal(draftMode(drafts, "a"), "replace");
    assert.equal(draftNumber(drafts.a), "8");
    assert.equal(draftAmount(drafts.a ?? "", counted), 3);
    assert.deepEqual(lineEntry(drafts, counted), { line_id: "a", quantity: 3 });
    assert.equal(totalWithPending(counted, pendingFromDrafts(drafts, [counted])), 8);
    // A lower total corrects downwards; zero empties it.
    assert.deepEqual(lineEntry(withDraftMode({ a: "2" }, counted, "replace"), counted), { line_id: "a", quantity: -3 });
    assert.deepEqual(lineEntry(withDraftMode({ a: "0" }, counted, "replace"), counted), { line_id: "a", quantity: -5 });
  });

  it("switches back to adding and keeps the typed number", () => {
    const back = withDraftMode(withDraftMode({ a: "4" }, counted, "replace"), counted, "add");
    assert.deepEqual(back, { a: "4" });
    // Nothing typed: the mode alone is kept, and nothing is saved yet.
    const empty = withDraftMode({}, counted, "replace");
    assert.equal(draftMode(empty, "a"), "replace");
    assert.equal(lineEntry(empty, counted), null);
    assert.equal(draftProblem(empty, counted), "");
    assert.deepEqual(withDraftMode(empty, counted, "add"), {});
  });

  it("cannot replace on a line not counted yet", () => {
    assert.deepEqual(withDraftMode({ b: "2" }, fresh, "replace"), { b: "2" });
  });

  it("saves nothing when the new total is what is counted", () => {
    assert.equal(lineEntry(withDraftMode({ a: "5" }, counted, "replace"), counted), null);
  });

  it("refuses a negative total and a serial number above one", () => {
    assert.match(draftProblem({ a: "=-2" }, counted), /minst 0/);
    assert.equal(lineEntry({ a: "=-2" }, counted), null);
    assert.match(draftProblem({ s: "=2" }, serial), /serienummer/);
    assert.equal(draftProblem({ s: "=0" }, serial), "");
  });

  it("steps the typed total in replace mode, from what is counted", () => {
    assert.deepEqual(stepDraft({ a: "=" }, counted, 1), { a: "=6" });
    assert.deepEqual(stepDraft({ a: "=6" }, counted, -1), { a: "=5" });
    assert.deepEqual(stepDraft({ a: "=0" }, counted, -1), { a: "=0" });
    assert.deepEqual(addToDraft({ a: "=" }, counted, 12), { a: "=17" });
    // Adding mode is unchanged.
    assert.deepEqual(addToDraft({}, counted, 2), { a: "2" });
  });
});

describe("blind counting and deviations at the shelf", () => {
  it("knows the deviation only when both counted and expected are known", () => {
    assert.equal(deviation(line("a", { counted: 2, expected: 10, difference: -8 })), -8);
    assert.equal(deviation(line("a", { counted: 2, expected: 10 })), -8);
    assert.equal(deviation(line("a", { counted: 2 })), null);
    assert.equal(deviation(line("a", { expected: 2 })), null);
  });

  it("prompts on a noticeable deviation", () => {
    assert.equal(
      deviationNote(line("a", { counted: 2, expected: 10, difference: -8 }), false),
      "Avvikelse: -8 st mot saldo – stämmer det eller vill du kontrollräkna?",
    );
    assert.equal(deviationNote(line("a", { counted: 0, expected: 1, difference: -1 }), false).startsWith("Avvikelse: -1 st"), true);
    // Small against a large stock: no prompt when the stock was seen.
    assert.equal(deviationNote(line("a", { counted: 98, expected: 100, difference: -2 }), false), "");
    assert.equal(deviationNote(line("a", { counted: 10, expected: 10, difference: 0 }), false), "");
  });

  it("prompts on every deviation when counting blind", () => {
    assert.match(deviationNote(line("a", { counted: 98, expected: 100, difference: -2 }), true), /^Avvikelse: -2 st/);
    assert.equal(deviationNote(line("a", { counted: 100, expected: 100, difference: 0 }), true), "");
    // A count blind on the server hides the stock: nothing to compare.
    assert.equal(deviationNote(line("a", { counted: 98 }), true), "");
  });
});

describe("walking the warehouse", () => {
  it("sorts by shelf first, numbers as numbers, then article", () => {
    const lines = [
      line("a", { location_id: "a10", location_code: "A10", article_number: "100" }),
      line("b", { location_id: "a2", location_code: "A2", article_number: "200" }),
      line("c", { location_id: "a2", location_code: "A2", article_number: "100" }),
      line("d", { location_id: "a1", location_code: "A1", article_number: "900" }),
      line("e", { location_id: "a2", location_code: "A2", article_number: "100", lot_number: "L2" }),
      line("f", { location_id: "a2", location_code: "A2", article_number: "100", lot_number: "L10" }),
    ];
    assert.deepEqual(walkOrder(lines).map((l) => l.id), ["d", "c", "e", "f", "b", "a"]);
    assert.deepEqual(
      groupByPlace(walkOrder(lines)).map((group) => [group.location_code, group.lines.length]),
      [["A1", 1], ["A2", 4], ["A10", 1]],
    );
  });

  it("orders the places the same way", () => {
    const lines = [line("a", { location_id: "a10", location_code: "A10" }), line("b", { location_id: "a2", location_code: "A2" })];
    assert.deepEqual(countLocations(lines).map((place) => place.location_code), ["A2", "A10"]);
  });

  it("shows progress as counted of all", () => {
    assert.deepEqual(countedProgress({ line_count: 10, counted_count: 4 }), { text: "Räknade 4 av 10", share: 0.4 });
    assert.deepEqual(countedProgress({ line_count: 0, counted_count: 0 }), { text: "Räknade 0 av 0", share: 0 });
  });
});

describe("filtering what is left", () => {
  const lines = [
    line("open"),
    line("same", { counted: 4, expected: 4, difference: 0 }),
    line("less", { counted: 1, expected: 4, difference: -3 }),
    line("found", { counted: 2, found: true }),
    line("blind", { counted: 3 }),
  ];

  it("finds deviations: a difference, or goods found where not expected", () => {
    assert.deepEqual(lines.filter(isDeviation).map((l) => l.id), ["less", "found"]);
  });

  it("filters all, uncounted, deviations and unknowns", () => {
    assert.equal(filterLines(lines, "all").length, 5);
    assert.deepEqual(filterLines(lines, "uncounted").map((l) => l.id), ["open"]);
    assert.deepEqual(filterLines(lines, "deviations").map((l) => l.id), ["less", "found"]);
    assert.deepEqual(filterLines(lines, "unknowns"), []);
  });

  it("keeps a line worked on in view though it no longer matches", () => {
    assert.deepEqual(filterLines(lines, "uncounted", new Set(["same"])).map((l) => l.id), ["open", "same"]);
  });

  it("counts for the filter chips", () => {
    assert.deepEqual(filterCounts({ lines, unknowns: [{}, {}] }), {
      all: 5,
      uncounted: 1,
      deviations: 2,
      unknowns: 2,
    });
  });
});

describe("count order, other counters and quick scan", () => {
  const lines = [
    line("1", { location_code: "B2", part_name: "Oljefilter", counted: 4, difference: -1, difference_value: "-120.00" }),
    line("2", { location_code: "A10", part_name: "Bromsbelägg", counted: 10, difference: 6, difference_value: "30.00" }),
    line("3", { location_code: "A2", part_name: "Säkring", counted: null }),
    line("4", { location_code: "A1", part_name: "Hydraulslang", counted: 2, difference: 0, difference_value: "0.00" }),
  ];

  it("walks the shelves by default and sorts by name in Swedish", () => {
    assert.deepEqual(sortLines(lines, "shelf").map((item) => item.id), ["4", "3", "2", "1"]);
    assert.deepEqual(sortLines(lines, "name").map((item) => item.id), ["2", "4", "1", "3"]);
  });

  it("puts the largest deviation by value first, then by quantity, and the rest in walk order", () => {
    assert.deepEqual(sortLines(lines, "deviation").map((item) => item.id), ["1", "2", "4", "3"]);
    const noValues = lines.map((item) => ({ ...item, difference_value: null }));
    assert.deepEqual(sortLines(noValues, "deviation").map((item) => item.id), ["2", "1", "4", "3"]);
  });

  it("names the others who counted the line this round, not earlier rounds or oneself", () => {
    const counted = line("5", {
      round: 2,
      counted: 3,
      entries: [entry(1, 5, "sara@demo.se"), entry(2, 3, "patrik@demo.se"), entry(2, 1, "lager@demo.se"), entry(2, 2, "patrik@demo.se")],
    });
    const first = (email: string) => email.split("@")[0] ?? email;
    assert.deepEqual(otherCounters(counted, "lager@demo.se", first), ["patrik"]);
    assert.deepEqual(otherCounters(counted, "patrik@demo.se", first), ["lager"]);
  });

  it("remembers quick scan per device and survives storage that refuses", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    assert.equal(readQuickScan(storage), false);
    writeQuickScan(storage, true);
    assert.equal(readQuickScan(storage), true);
    writeQuickScan(storage, false);
    assert.equal(readQuickScan(storage), false);
    const broken = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); }, removeItem: () => { throw new Error("no"); } };
    assert.equal(readQuickScan(broken), false);
    writeQuickScan(broken, true);
  });
});
