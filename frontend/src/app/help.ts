// Help for someone new to workshops: how the app works for their role, and
// the words of the trade in plain Swedish. Pure, so tests/help.test.ts can
// check it. Shown by HelpPanel.tsx.

import type { UserRole } from "../shared/roles";

export type HelpGuide = { title: string; steps: string[] };

const TECHNICIAN: HelpGuide = {
  title: "Så jobbar du som tekniker",
  steps: [
    "Mina jobb visar dagens jobb överst. Tryck på ett jobb för att öppna det.",
    "Tryck Påbörja när du börjar. Klockan räknar tiden åt dig.",
    "Skanna eller skriv in delarna du använder. De dras från din bil.",
    "Skriv kort vad du har gjort. Ta gärna ett foto.",
    "Tryck Klar – skicka till fakturering. Kontoret tar det därifrån.",
  ],
};

const OFFICE: HelpGuide = {
  title: "Så jobbar du på kontoret",
  steps: [
    "Arbetsordrar är jobben. Översikten visar dem i ordning, med det som ska faktureras överst.",
    "Ny arbetsorder skapar ett jobb och ger det till en tekniker.",
    "När teknikern är klar hamnar jobbet under Klara att fakturera. Öppna det, titta igenom underlaget och tryck Markera fakturerad.",
    "Själva fakturan görs i Pyramid. Fliken Pyramid gör filen som läses in där.",
    "Kunder, maskiner och priser ändras under sina egna flikar.",
  ],
};

const WAREHOUSE: HelpGuide = {
  title: "Så jobbar du i lagret",
  steps: [
    "Översikten visar bara det som behöver göras, till exempel varor som håller på att ta slut.",
    "Ta emot varor när en leverans kommer: skanna varan och välj hylla.",
    "Inventering betyder att räkna det som finns på hyllorna, så att siffrorna i appen stämmer.",
    "Under Mer finns resten: fylla på servicebilarna, platser och avstämningar.",
  ],
};

const ADMIN: HelpGuide = {
  title: "Så jobbar du som administratör",
  steps: [
    "Du ser allt: Arbetsordrar som kontoret, Mina jobb som teknikern, och Lager.",
    "Användare: lägg upp personalen och välj vad var och en får göra.",
    "Ändringslogg: se vem som har ändrat priser, underlag och användare, och när.",
    "En inventering godkänns alltid av någon annan än den som räknade.",
  ],
};

const VIEWER: HelpGuide = {
  title: "Så funkar Fältkoll",
  steps: [
    "Du kan titta på jobben och lagret men inte ändra något.",
    "Arbetsordrar är jobben hos kunderna. Lager visar varorna och hur många som finns.",
  ],
};

export function helpFor(role: UserRole): HelpGuide {
  switch (role) {
    case "technician":
      return TECHNICIAN;
    case "office":
      return OFFICE;
    case "warehouse":
      return WAREHOUSE;
    case "customer_admin":
    case "workshop_manager":
      return ADMIN;
    default:
      return VIEWER;
  }
}

// The words a newcomer meets in the app, in alphabetical order.
export const GLOSSARY: readonly [term: string, meaning: string][] = [
  ["Arbetsorder", "Ett jobb hos en kund, med ett eget nummer (till exempel 1001)."],
  ["Artikel", "En vara i lagret, till exempel ett oljefilter."],
  ["Avstämning", "En rättelse av hur många av en vara som finns. En annan person godkänner den."],
  ["Batch", "Varor av samma sort från samma leverans, med samma bäst före-datum, till exempel en låda olja."],
  ["EAN-kod", "Streckkoden på förpackningen."],
  ["Fakturaunderlag", "Tid, delar och resor för ett jobb, sammanställt så att kontoret kan göra fakturan."],
  ["Framkörning", "En fast avgift för att åka ut till kunden."],
  ["Inventering", "Att räkna allt som finns på hyllorna, så att siffrorna i appen stämmer."],
  ["Maskinkort (MK-nummer)", "Kundens maskin med ett eget nummer, så att man ser allt som har gjorts på den."],
  ["Milersättning", "Betalt per kilometer man kör till och från kunden."],
  ["Miniminivå", "När det finns färre än så här av en vara är det dags att beställa mer."],
  ["Pyramid", "Affärssystemet där fakturan görs. Fältkoll gör underlaget, Pyramid fakturan."],
  ["Påbörjad kvart", "Tiden avrundas uppåt till närmaste 15 minuter."],
  ["Restid", "Tiden det tar att åka till och från kunden."],
  ["Saldo", "Hur många av en vara som finns."],
  ["Serienummer", "Ett unikt nummer på en enskild del, till exempel en hydraulpump."],
];

// Whether the welcome card has been put away, per user (email) and device.
const SEEN_KEY = "faltkoll.help.seen";

export function helpSeen(storage: Pick<Storage, "getItem"> | undefined, who: string): boolean {
  try {
    if (!storage) return true;
    return (storage.getItem(SEEN_KEY) ?? "").split(",").includes(who);
  } catch {
    return true;
  }
}

export function markHelpSeen(storage: Pick<Storage, "getItem" | "setItem"> | undefined, who: string): void {
  try {
    if (!storage || helpSeen(storage, who)) return;
    const seen = (storage.getItem(SEEN_KEY) ?? "").split(",").filter(Boolean);
    storage.setItem(SEEN_KEY, [...seen, who].join(","));
  } catch {
    // No storage: the card shows again next time, which is harmless.
  }
}
