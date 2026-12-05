import { ApiError } from "../api";

// Swedish translations of the Workshop backend's error messages
// (backend/app/workshop/service.py and router.py). Unknown messages are
// shown unchanged.
const BACKEND_MESSAGES: Record<string, string> = {
  "Work order already exists": "Det finns redan en arbetsorder med det numret.",
  // Also returned when the number is an active alias of another part.
  "Article number already exists":
    "Numret används redan som artikelnummer eller alias för en artikel.",
  "Part not found": "Artikeln hittades inte.",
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
};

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
  if (message in BACKEND_MESSAGES) return BACKEND_MESSAGES[message];
  const onOrder = /^Only (-?[\d.]+) of this part is on the work order$/.exec(message);
  if (onOrder) return `Det finns bara ${onOrder[1].replace(".", ",")} av artikeln på ordern.`;
  if (message.startsWith("Only the office can change")) {
    return "Bara kontoret kan ändra tekniker, uppdrag och timmar.";
  }
  return message;
}

export function workshopErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && typeof error.detail === "string") {
    return translateBackendMessage(error.detail);
  }

  if (error instanceof ApiError && isForbiddenCharacterError(error.detail)) {
    return FORBIDDEN_CHARACTER_TRANSLATION;
  }

  const validation = error instanceof ApiError ? validationTranslation(error.detail) : null;
  if (validation) return validation;

  if (error instanceof Error && error.message) {
    return error.message;
  }

  return fallback;
}
