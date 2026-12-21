// Free-text search for lists: work orders, customers and machine cards.
//
// What a person types is split into words, and every word has to be found
// somewhere among the record's fields, in any order. Case, spaces, hyphens
// and dots do not matter, so "c63", "2192", "2192 c63", "2192c63" and
// "C 63" all find a machine with MK number "2192" and model "C63", and
// "mk2192" finds "MK-2192". Pure, so tests/search.test.ts can check it.

import type { Customer, Job, Machine } from "./jobTypes";

export type SearchField = string | number | null | undefined;

/** Lower case, letters and digits only (å, ä, ö kept). */
export function squash(value: SearchField): string {
  if (value === null || value === undefined) return "";
  return String(value)
    .toLocaleLowerCase("sv")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The words of a query, squashed; empty words dropped. */
export function searchWords(query: string): string[] {
  return query
    .split(/\s+/)
    .map(squash)
    .filter((word) => word !== "");
}

/**
 * How well a record matches the query: 0 is no match. Every word must be
 * in one of the fields (or the whole query, squashed, in one field, so
 * "2192 c63" also finds a model written "2192C63"). A field that equals a
 * word or starts with it ranks higher, so typing a whole MK number puts
 * that machine first.
 */
export function searchScore(query: string, fields: SearchField[]): number {
  const words = searchWords(query);
  if (words.length === 0) return 1;
  const keys = fields.map(squash).filter((key) => key !== "");
  if (keys.length === 0) return 0;
  const whole = words.join("");
  const everyWord = words.every((word) => keys.some((key) => key.includes(word)));
  const asOne = keys.some((key) => key.includes(whole));
  if (!everyWord && !asOne) return 0;
  let score = 1;
  for (const word of words) {
    if (keys.some((key) => key === word)) score += 3;
    else if (keys.some((key) => key.startsWith(word))) score += 2;
    else if (keys.some((key) => key.endsWith(word))) score += 1;
  }
  return score;
}

/** True when the record matches; an empty query matches everything. */
export function matchesSearch(query: string, fields: SearchField[]): boolean {
  return searchScore(query, fields) > 0;
}

/**
 * The items that match, best first; items that score the same keep their
 * order. An empty query gives the list as it was.
 */
export function searchList<T>(items: readonly T[], query: string, fields: (item: T) => SearchField[]): T[] {
  if (searchWords(query).length === 0) return [...items];
  return items
    .map((item, index) => ({ item, index, score: searchScore(query, fields(item)) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((hit) => hit.item);
}

/** What a machine card can be found by, with its owner. */
export function machineFields(machine: Machine | undefined, owner?: Customer): SearchField[] {
  if (!machine) return [];
  return [
    machine.machine_number,
    machine.model,
    // Written together as on the machine's plate: "2192 C63".
    `${machine.machine_number} ${machine.model}`,
    machine.registration_number,
    machine.year,
    owner?.name,
    owner?.customer_number,
  ];
}

/** What a customer can be found by. */
export function customerFields(customer: Customer | undefined): SearchField[] {
  if (!customer) return [];
  return [
    customer.name,
    customer.customer_number,
    customer.phone,
    customer.email,
    customer.address,
    customer.org_number,
  ];
}

/** What a work order can be found by: its own text, machine and customer. */
export function jobFields(job: Job, machine?: Machine, customer?: Customer): SearchField[] {
  return [
    job.order_number,
    job.description,
    job.customer_reference,
    ...machineFields(machine, customer),
    customer?.address,
    customer?.phone,
  ];
}
