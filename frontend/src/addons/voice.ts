// "tolv komma fem liter olja från Saras bil" -> 12.5, l, "olja", "saras bil".
// A suggestion only: the person corrects it and presses Spara. Pure, so
// tests/addons.test.ts can check it.

import { personName } from "../shared/utils.ts";

const ONES: Record<string, number> = {
  noll: 0, en: 1, ett: 1, två: 2, tre: 3, fyra: 4, fem: 5, sex: 6, sju: 7, åtta: 8, nio: 9, tio: 10, elva: 11, tolv: 12, tretton: 13,
  fjorton: 14, femton: 15, sexton: 16, sjutton: 17, arton: 18, nitton: 19,
};
const TENS: Record<string, number> = { tjugo: 20, trettio: 30, fyrtio: 40, femtio: 50, sextio: 60, sjuttio: 70, åttio: 80, nittio: 90 };
const UNITS: Record<string, string> = { liter: "l", l: "l", meter: "m", m: "m", kilo: "kg", kilogram: "kg", kg: "kg", stycken: "st", styck: "st", st: "st" };

/** One spoken word as a number: "tolv", "tjugofem", "hundra", "12". */
function wordNumber(word: string): number | null {
  if (/^\d+$/.test(word)) return Number(word);
  if (word in ONES) return ONES[word] ?? null;
  if (word in TENS) return TENS[word] ?? null;
  for (const [ten, value] of Object.entries(TENS)) {
    const rest = word.startsWith(ten) ? ONES[word.slice(ten.length)] : undefined;
    if (rest !== undefined && rest > 0 && rest < 10) return value + rest;
  }
  const hundreds = /^(.*?)hundra(.*)$/.exec(word);
  if (hundreds) {
    const times = hundreds[1] ? wordNumber(hundreds[1]) : 1;
    const rest = hundreds[2] ? wordNumber(hundreds[2]) : 0;
    return times !== null && rest !== null && times < 10 && rest < 100 ? times * 100 + rest : null;
  }
  return null;
}

export type Spoken = { quantity: string | null; unit: string | null; part: string; place: string };

export function parseSpoken(text: string): Spoken {
  const words = text.toLowerCase().replace(/(\d),(\d)/g, "$1 komma $2").replace(/(\d)\.(\d)/g, "$1 komma $2").replace(/[.,!?]/g, " ").split(/\s+/).filter(Boolean);
  let quantity: string | null = null;
  let unit: string | null = null;
  const rest: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? "";
    // "en" in the middle of a name is no number.
    const value: number | null = quantity === null && rest.length === 0 ? wordNumber(word) : null;
    if (value === null) {
      if (quantity !== null && unit === null && rest.length === 0 && word in UNITS) unit = UNITS[word] ?? null;
      else rest.push(word);
      continue;
    }
    quantity = String(value);
    // "två och en halv"
    const half = words[at + 1] === "och" ? (words[at + 2] === "en" || words[at + 2] === "ett" ? at + 3 : at + 2) : 0;
    if (half && /^halvt?$/.test(words[half] ?? "")) {
      quantity = `${value}.5`;
      at = half;
    } else if (words[at + 1] === "komma") {
      // Each word after the comma: "komma två fem" is 25 hundredths.
      let decimals = "";
      let next = at + 2;
      for (; next < words.length; next += 1) {
        const digit = wordNumber(words[next] ?? "");
        if (digit === null) break;
        decimals += String(digit);
      }
      if (decimals) {
        quantity = `${value}.${decimals}`;
        at = next - 1;
      }
    }
  }
  const from = rest.lastIndexOf("från") >= 0 ? rest.lastIndexOf("från") : rest.lastIndexOf("ur");
  const part = (from >= 0 ? rest.slice(0, from) : rest).filter((word) => !["ta", "tog", "har", "tagit", "jag"].includes(word));
  return { quantity, unit, part: part.join(" "), place: from >= 0 ? rest.slice(from + 1).join(" ") : "" };
}

type Place = { id: string; name: string; code: string; technician_id: string | null };

/** The places the words can mean; more than one leaves the choice open.
 * "Saras bil" is the van whose technician, name or code says Sara. */
export function placesFor(spoken: string, places: readonly Place[], people: readonly { id: string; email: string }[]): Place[] {
  const words = spoken.toLowerCase().split(/\s+/).filter((word) => word && !["bil", "bilen", "servicebil", "min", "mitt"].includes(word));
  if (!spoken.trim()) return [];
  const van = /\b(bil|bilen|servicebil)\b/.test(spoken.toLowerCase());
  return places.filter((place) => {
    if (van && !place.technician_id) return false;
    const owner = people.find((each) => each.id === place.technician_id);
    const known = `${place.name} ${place.code} ${owner ? personName(owner.email) : ""}`.toLowerCase();
    const parts = known.split(/[^\p{L}\d]+/u).filter(Boolean);
    return words.length > 0 && words.every((word) => parts.some((part) => part === word || `${part}s` === word));
  });
}

// What browsers call speech recognition; not in TypeScript's library.
type Recognition = {
  lang: string;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
};

/** The browser's own speech recognition, or null where there is none. The
 * sound goes to the browser's maker in most browsers, never to Havra, and
 * is not kept here. */
export function speechRecognition(): Recognition | null {
  const host = globalThis as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Maker = host.SpeechRecognition ?? host.webkitSpeechRecognition;
  return Maker ? new Maker() : null;
}
