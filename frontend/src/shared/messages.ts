// The .ts extension lets `node --test` load this module directly.
import { ApiError } from "../api/errors.ts";

// Swedish translations of the Workshop backend's error messages
// (backend/app/workshop/service.py and router.py). Unknown messages are
// shown unchanged.
const BACKEND_MESSAGES: Record<string, string> = {
  "Work order already exists": "Det finns redan en arbetsorder med det numret.",
  // Also returned when the number is an active alias of another part.
  "Article number already exists":
    "Numret används redan som artikelnummer eller alias för en artikel.",
  "Part not found": "Artikeln hittades inte.",
  "Internal material orders are never completed or invoiced":
    "Intern verkstad och Garanti/reklamation samlar material och klarmarkeras aldrig.",
  "Work order not found": "Arbetsordern hittades inte.",
  // Older backends block a withdrawal beyond stock; v2 registers it and
  // flags the part for counting.
  "Insufficient stock":
    "Otillräckligt lagersaldo. Uttaget registrerades inte – kontrollera aktuellt saldo.",
  "The work order is completed. Reopen it first.":
    "Arbetsordern är avslutad. Be kontoret öppna den igen först.",
  "The work order is assigned to another technician":
    "Jobbet är tilldelat en annan tekniker.",
  "The assignee must be an active technician in your company":
    "Välj en aktiv tekniker i ert företag.",
  "Machine number already exists": "Det finns redan en maskin med det MK-numret.",
  "Customer not found": "Kunden hittades inte.",
  "Machine not found": "Maskinen hittades inte.",
  "The work order is already invoiced": "Arbetsordern är redan fakturerad.",
  "The work order is already completed": "Arbetsordern är redan klar.",
  "Hours can be adjusted when the job is completed and not yet invoiced":
    "Timmarna kan bara ändras när jobbet är klart och inte fakturerat.",
  "Only a completed, not yet invoiced work order can be reopened":
    "Bara en klar, ofakturerad arbetsorder kan öppnas igen.",
  "Only a completed work order can be invoiced":
    "Bara en klar arbetsorder kan markeras som fakturerad.",
  "Reconciliation not found": "Avstämningen hittades inte.",
  "Idempotency-Key has already been used for a different receipt":
    "Inleveransen kunde inte registreras eftersom den krockade med en tidigare registrering. Kontrollera listan och försök igen.",
  "Stock would exceed the maximum quantity":
    "Saldot på platsen skulle bli högre än det högsta tillåtna. Kontrollera antalet.",
  "Reconciliation has already been reviewed":
    "Avstämningen har redan granskats av någon annan.",
  "Stock has changed since the count was recorded. Create a new reconciliation.":
    "Lagersaldot har ändrats sedan räkningen registrerades. Avstämningen kan inte godkännas – registrera en ny räkning.",
  "The change conflicts with existing data":
    "Ändringen krockar med befintliga uppgifter.",
  "Platform administrators cannot access workshop data":
    "Plattformsadministratörer har inte åtkomst till verkstadsdata.",
  "User has no assigned tenant": "Du saknar en kopplad kundmiljö.",
  "Part number not found": "Numret hittades inte på artikeln.",
  "The primary number cannot be retired. Change the primary number instead.":
    "Primärnumret kan inte pensioneras. Byt primärnummer i stället.",
  "Part number is already retired": "Numret är redan pensionerat.",
  "The new primary number is the same as the current one":
    "Det nya primärnumret är samma som det nuvarande.",
  "Part has no active primary number":
    "Artikeln saknar ett aktivt primärnummer. Kontakta support.",
  "The part's primary number was changed concurrently":
    "Primärnumret ändrades samtidigt av någon annan. Kontrollera historiken och försök igen.",
  "The change conflicted with a concurrent change. Try again.":
    "Ändringen krockade med en samtidig ändring. Försök igen.",
  "The part is counted in whole units":
    "Artikeln räknas i hela enheter. Ange ett heltal.",
  "The part has a quantity with decimals (stock, minimum level or a barcode factor). Change it first.":
    "Artikeln har ett saldo, en miniminivå eller en förpackning med decimaler. Ändra det först, eller låt artikeln säljas i delar.",
  "The barcode already exists": "Streckkoden finns redan på en artikel.",
  "The code is already an article number or alias of a part":
    "Koden används redan som artikelnummer eller alias.",
  "The number is already a barcode of a part":
    "Numret används redan som streckkod på en artikel.",
  "Barcode not found": "Streckkoden hittades inte. Den kan redan vara borttagen.",
  "Image not found": "Artikeln har ingen bild.",
  "The file is not a JPEG, PNG or WebP image":
    "Filen är inte en bild i formatet JPEG, PNG eller WebP.",
  "The image is larger than 15 MB": "Bilden är större än 15 MB. Välj en mindre bild.",
  "The image has more than 50 megapixels":
    "Bilden har för hög upplösning (mer än 50 megapixlar). Välj en mindre bild.",
  // Stock locations (backend/app/workshop/locations_service.py).
  "Location not found": "Platsen hittades inte.",
  "The location is archived": "Platsen är arkiverad och tar inte emot något nytt.",
  "Location code already exists": "Det finns redan en aktiv plats med den koden.",
  "The technician already has a vehicle": "Teknikern har redan en servicebil.",
  "The vehicle's technician must be an active user in your company who works on jobs":
    "Välj en aktiv tekniker i ert företag till bilen.",
  "Only a vehicle has a technician": "Bara en servicebil kopplas till en tekniker.",
  "The parent location is archived": "Platsen den ska ligga i är arkiverad.",
  "The default location cannot be archived. Make another location the default first.":
    "Standardplatsen kan inte arkiveras. Gör en annan plats till standard först.",
  "The location still holds stock. Move or count it first.":
    "Platsen har fortfarande saldo. Flytta eller inventera det först.",
  "The location has stock flagged for a count. Count it first.":
    "Platsen har artiklar som är flaggade för inventering. Räkna dem först.",
  "The location has active locations in it. Archive them first.":
    "Det finns aktiva platser i platsen. Arkivera dem först.",
  "A vehicle cannot be the default location": "En servicebil kan inte vara standardplats.",
  "A warehouse is not placed in another location": "Ett lager ligger inte i en annan plats.",
  "A vehicle is not placed in another location": "En servicebil ligger inte i en annan plats.",
  "A zone must be in a warehouse": "En zon ska ligga i ett lager.",
  "A shelf must be in a warehouse or a zone": "En hylla ska ligga i ett lager eller en zon.",
  "A bin must be on a shelf": "Ett fack ska ligga på en hylla.",
  "Idempotency-Key has already been used for a different transfer":
    "Flytten krockade med en tidigare registrering. Kontrollera listan och försök igen.",
  // Every change sent with an Idempotency-Key (backend/app/core/idempotency.py)
  // and presses sent later from a phone that was offline.
  "The Idempotency-Key was already used for a different request":
    "Ändringen krockade med en annan ändring som skickades med samma nyckel. Gör om den.",
  "The change was already saved": "Ändringen är redan sparad.",
  "Idempotency-Key must be a UUID": "Ändringen kunde inte skickas (ogiltig nyckel). Gör om den.",
  "The time is more than 30 days old": "Tiden är mer än 30 dagar gammal och kan inte sparas.",
  // Batches and serial numbers (backend/app/workshop/lots.py and the
  // services that use it).
  "Lot not found": "Batchen eller serienumret hittades inte.",
  "The part is not tracked per batch or serial number":
    "Artikeln spåras inte per batch eller serienummer. Ange inget batch- eller serienummer.",
  "Give the serial number of every unit": "Ange serienumret för varje enhet.",
  "Give the batch number: no batch of the part within its best-before date is in stock at the location":
    "Ange batchnumret: det finns ingen batch inom bäst före-datum på platsen.",
  "Give the batch number of the goods": "Ange batchnumret som står på förpackningen.",
  "A serial number is one unit": "Ett serienummer är en enhet.",
  "The serial number is already at the location": "Serienumret finns redan på platsen.",
  "Give the batch or serial number counted": "Ange batch- eller serienumret som räknades.",
  "Give the batches or serial numbers returned: the work order holds the part from more than one":
    "Ange vilka batcher eller serienummer som lämnas tillbaka: ordern har artikeln från flera.",
  "The part already has this tracking": "Artikeln har redan den spårningen.",
  "Count the part first: its stock at a location is below zero or flagged for a count":
    "Räkna artikeln först: saldot på en plats är under noll eller flaggat för inventering.",
  "Batch and serial numbers can only be swapped while the part has no stock in lots":
    "Batch- och serienummer kan bara bytas när artikeln saknar saldo i batcher eller serienummer.",
  "The part has no stock at a location in the list": "Artikeln har inget saldo på en av platserna i listan.",
  "A part with serial numbers is counted in whole units":
    "En artikel med serienummer räknas i hela enheter.",
  "Best-before dates need batch or serial numbers":
    "Bäst före-datum kräver batch- eller serienummer.",
  // Stock counts (backend/app/workshop/stock_count_service.py and
  // open_counts.py).
  "Stock count not found": "Inventeringen hittades inte.",
  "Count line not found": "Raden finns inte i inventeringen.",
  "Unknown item not found": "Den okända varan hittades inte.",
  "There is nothing to count here that is not already being counted in another count":
    "Det finns inget att räkna här som inte redan räknas i en annan inventering.",
  "The count is not open for counting": "Inventeringen är inte öppen för räkning.",
  "The count is not in review": "Inventeringen är inte skickad till granskning.",
  "The count is approved or cancelled": "Inventeringen är redan godkänd eller avbruten.",
  "The location is not part of the count": "Platsen ingår inte i inventeringen.",
  "The counted quantity cannot be below zero": "Det räknade kan inte bli mindre än noll.",
  "You counted in this count. Someone else must approve it.":
    "Du har räknat i inventeringen. Någon annan måste godkänna den.",
  "The item is already linked to a part or dismissed":
    "Varan är redan kopplad till en artikel eller avfärdad.",
  "The part's batch or serial tracking changed after the count was created":
    "Artikelns spårning ändrades efter att inventeringen startades. Avbryt inventeringen och starta en ny.",
  "Only the person who created the count, or someone who approves counts, can cancel it":
    "Bara den som startade inventeringen eller en administratör kan avbryta den.",
  "The part is being counted in an open stock count. Approve or cancel the count first.":
    "Artikeln räknas i en pågående inventering. Godkänn eller avbryt den först.",
  "The location is being counted in an open stock count. Approve or cancel the count first.":
    "Platsen räknas i en pågående inventering. Godkänn eller avbryt den först.",
  "You registered this count. Someone else must approve it.":
    "Du registrerade räkningen. Någon annan måste godkänna den.",
  // The clock, travel and photos (backend/app/workshop/work_order_service.py
  // and field_service.py).
  "The clock on this work order runs for someone else. Pause it first.":
    "Klockan på jobbet går redan för någon annan. Den måste pausas först.",
  "Your clock was started on another job at the same time. Try again.":
    "Din klocka startades på ett annat jobb samtidigt. Försök igen.",
  "Travel can be changed until the job is completed. The office adjusts it after that.":
    "Restid och resor kan ändras tills jobbet är klart. Därefter justerar kontoret dem.",
  "Only the one who added it, or the office, can remove it":
    "Bara den som lade till den, eller kontoret, kan ta bort den.",
  "Charge not found": "Raden hittades inte. Den kan redan vara borttagen.",
  "Photo not found": "Fotot hittades inte. Det kan redan vara borttaget.",
  "Travel time is given in quarter hours": "Restid anges i kvartar, t.ex. 0,75 eller 1,5.",
  "Call-outs are whole numbers": "Framkörning anges i hela antal.",
  "Kilometres have at most one decimal": "Kilometer anges med högst en decimal.",
  "quantity cannot be empty": "Ange antalet.",
  // Invoicing and prices (backend/app/workshop/billing.py and
  // work_order_service.py).
  "Every row needs a price before the work order is invoiced":
    "Alla rader måste ha ett pris innan ordern markeras fakturerad. Sätt priset på raderna som saknar det.",
  "The part is not on the work order": "Artikeln finns inte längre på arbetsordern.",
  "billed_hours must be a number": "Ange timmarna, 0 om inget ska debiteras.",
  // Customers and machines (backend/app/workshop/registry_service.py).
  "The machine is archived": "Maskinen är arkiverad och kan inte få nya arbetsordrar. Återställ den först.",
  "The machine's customer is archived":
    "Maskinens kund är arkiverad och kan inte få nya arbetsordrar. Återställ kunden först.",
  "The customer is archived": "Kunden är arkiverad. Återställ kunden först.",
  "It is already archived": "Den är redan arkiverad.",
  "It is not archived": "Den är inte arkiverad.",
  "The customer must have a name": "Kunden måste ha ett namn.",
  "The discount cannot be empty; use 0 for none": "Ange rabatten, 0 om kunden inte har någon.",
  "machine_number cannot be empty": "Ange maskinens MK-nummer.",
  "model cannot be empty": "Ange modellen.",
  "customer_id cannot be empty": "Välj vem som äger maskinen.",
  "Customer number already exists": "Det finns redan en kund med det kundnumret.",
  // Pyramid files (backend/app/workshop/integration/service.py).
  "The integration settings no longer fit; open them and save them again":
    "Inställningarna för Pyramid passar inte längre. Öppna Inställningar, kontrollera dem och spara igen.",
  "The file is larger than 5 MB": "Filen är större än 5 MB. Dela upp den i flera filer.",
  "Set from which invoicing date orders are exported before the first export":
    "Ange under Inställningar från vilket fakturadatum order ska exporteras innan den första filen skapas.",
  "No invoiced orders are ready to export": "Inga fakturerade order väntar på att skickas till Pyramid.",
  "Only an export of invoice bases can be made again": "Bara en fil med fakturaunderlag kan göras om.",
  "The settings were saved by someone else at the same time; try again":
    "Någon annan sparade inställningarna samtidigt. Ladda om och försök igen.",
  "The data changed during the import; nothing was saved. Try again":
    "Uppgifterna ändrades under importen, så inget sparades. Försök igen.",
  "Run not found": "Körningen hittades inte.",
  // Lägg upp lagret (backend/app/workshop/setup_import.py).
  "Old Excel files (.xls) cannot be read; save the file as .xlsx or CSV":
    "Gamla Excel-filer (.xls) kan inte läsas. Öppna filen i Excel och spara den som .xlsx eller CSV.",
  "The file is neither an Excel workbook (.xlsx) nor a text file with columns":
    "Filen är varken en Excel-fil (.xlsx) eller en CSV-fil med kolumner.",
  "The file has no row with column names": "Filen har ingen rad med rubriker. Lägg rubrikerna på första raden.",
  "The file has more than 20000 rows; split it": "Filen har fler än 20 000 rader. Dela upp den i flera filer.",
  "File not found": "Körningen har ingen fil.",
};

// Messages with a batch or serial number, a date, a location or a quantity
// in them. Quantities come as "2.5"; shown as "2,5".
const PATTERN_MESSAGES: [RegExp, (match: RegExpExecArray) => string][] = [
  [/^(.+) is listed twice$/, (match) => `${match[1]} finns två gånger i listan.`],
  [/^At most ([\d.]+) on one row$/, (match) => `Högst ${(match[1] ?? "").replace(".", ",")} på en rad.`],
  [/^Give the best-before date of (.+)$/, (match) => `Ange bäst före-datum för ${match[1]}.`],
  [
    /^(.+) already has the best-before date (\d{4}-\d{2}-\d{2})$/,
    (match) => `${match[1]} har redan bäst före ${match[2]}. Kontrollera datumet.`,
  ],
  [/^Serial number (.+) is already in stock$/, (match) => `Serienumret ${match[1]} finns redan i lager.`],
  [
    /^Only (-?[\d.]+) of (.+) is on the work order$/,
    (match) => `Det finns bara ${(match[1] ?? "").replace(".", ",")} av ${match[2]} på ordern.`,
  ],
  [
    /^The lots at (.+) must add up to its stock of (-?[\d.]+)$/,
    (match) => `Batcherna på ${match[1]} ska tillsammans bli saldot där, ${(match[2] ?? "").replace(".", ",")}.`,
  ],
  [
    /^(\d+) lines are not counted yet\. Count them \(0 if none are there\)\.$/,
    (match) => `${match[1]} rader är inte räknade än. Räkna dem (0 om inget finns där).`,
  ],
  [
    /^(\d+) unknown items are not linked to a part or dismissed yet$/,
    (match) => `${match[1]} okända varor är inte kopplade till en artikel eller avfärdade än.`,
  ],
  [
    /^The stock of (\d+) lines was counted again or got batch or serial numbers after it was counted here\. Send them for a recount\.$/,
    (match) =>
      `Saldot på ${match[1]} rader har räknats i en annan räkning eller fått batch- eller serienummer efter att det räknades här. Skicka raderna på omräkning.`,
  ],
  [
    /^The stock is being counted in the stock count "(.+)"\. Count it there\.$/,
    (match) => `Saldot räknas i inventeringen "${match[1]}". Räkna det där.`,
  ],
];

// 422 validation messages (pydantic) the forms can still meet, by a part
// of the message.
const VALIDATION_MESSAGES: [string, string][] = [
  ["Choose two different locations", "Välj två olika platser."],
  [
    "Code must not contain",
    "Koden får inte innehålla tabbar, radbrytningar, osynliga tecken eller specialmellanslag.",
  ],
  [
    "Name must not contain",
    "Namnet får inte innehålla tabbar, radbrytningar, osynliga tecken eller specialmellanslag.",
  ],
  [
    "Batch or serial number must not contain",
    "Batch- och serienummer får inte innehålla tabbar, radbrytningar, osynliga tecken eller specialmellanslag.",
  ],
  [
    "The quantities of the batches or serial numbers must add up to the quantity",
    "Antalen per batch eller serienummer ska tillsammans bli antalet.",
  ],
  [
    "The stock of a part with batch or serial numbers is entered with a receipt that names them",
    "En artikel med batch- eller serienummer får sitt saldo genom en inleverans som anger dem.",
  ],
  ["A part with serial numbers is counted in whole units", "En artikel med serienummer räknas i hela enheter."],
  ["Best-before dates need batch or serial numbers", "Bäst före-datum kräver batch- eller serienummer."],
  [
    "Lots are only given when the part gets batch or serial numbers",
    "Batcher anges bara när artikeln får batch- eller serienummer.",
  ],
  ["Only a rolling count takes a number of parts", "Bara en rullande inventering har ett antal artiklar."],
  [
    "Give either a line of the count or a part and a location",
    "Ange antingen en rad i inventeringen eller en artikel och en plats.",
  ],
  ["Give the part the goods are", "Välj vilken artikel varan är."],
  ["A dismissed item is linked to no part", "En avfärdad vara kopplas inte till någon artikel."],
  ["Travel time is given in quarter hours", "Restid anges i kvartar, t.ex. 0,75 eller 1,5."],
  ["Call-outs are whole numbers", "Framkörning anges i hela antal."],
  ["Kilometres have at most one decimal", "Kilometer anges med högst en decimal."],
  ["value is not a valid email address", "E-postadressen ser inte rätt ut."],
  ["Choose a work order", "Välj arbetsorder, eller Garanti/reklamation eller Intern verkstad."],
];

function validationTranslation(detail: unknown): string | null {
  if (!Array.isArray(detail)) return null;
  for (const issue of detail) {
    if (typeof issue?.msg !== "string") continue;
    const match = VALIDATION_MESSAGES.find(([english]) => issue.msg.includes(english));
    if (match) return match[1];
  }
  return null;
}

// 422 from the backend's article number rule
// (backend/app/workshop/part_number_rules.py).
const FORBIDDEN_CHARACTER_MESSAGE = "Article number must not contain";
const FORBIDDEN_CHARACTER_TRANSLATION =
  "Artikelnumret får inte innehålla tabbar, radbrytningar, osynliga tecken eller specialmellanslag. Endast vanliga mellanslag är tillåtna.";

function isForbiddenCharacterError(detail: unknown): boolean {
  return (
    Array.isArray(detail) &&
    detail.some(
      (issue) =>
        typeof issue?.msg === "string" &&
        issue.msg.includes(FORBIDDEN_CHARACTER_MESSAGE)
    )
  );
}

export function translateBackendMessage(message: string): string {
  const known = Object.hasOwn(BACKEND_MESSAGES, message) ? BACKEND_MESSAGES[message] : undefined;
  if (known !== undefined) return known;
  const onOrder = /^Only (-?[\d.]+) of this part is on the work order$/.exec(message);
  if (onOrder) return `Det finns bara ${(onOrder[1] ?? "").replace(".", ",")} av artikeln på ordern.`;
  for (const [pattern, translate] of PATTERN_MESSAGES) {
    const match = pattern.exec(message);
    if (match) return translate(match);
  }
  if (message.startsWith("Only the office can change")) {
    return "Bara kontoret kan ändra tekniker, uppdrag, maskin, timmar och timpris.";
  }
  return message;
}

// A backend text with no translation: English words and no Swedish letters.
// Shown as the caller's Swedish fallback instead, so a user never meets an
// untranslated English error or a raw status code.
const ENGLISH = /\b(the|is|not|must|cannot|can't|should|be|already|found|invalid|field|required|value|input|only|than)\b/i;

export function looksUntranslated(text: string): boolean {
  return !/[åäöÅÄÖ]/.test(text) && ENGLISH.test(text);
}

export function workshopErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && typeof error.detail === "string") {
    const translated = translateBackendMessage(error.detail);
    return looksUntranslated(translated) ? fallback : translated;
  }

  if (error instanceof ApiError && isForbiddenCharacterError(error.detail)) {
    return FORBIDDEN_CHARACTER_TRANSLATION;
  }

  const validation = error instanceof ApiError ? validationTranslation(error.detail) : null;
  if (validation) return validation;
  if (error instanceof ApiError && Array.isArray(error.detail)) {
    return `${fallback} Kontrollera uppgifterna och försök igen.`;
  }

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return fallback;
}
