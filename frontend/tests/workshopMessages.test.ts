// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { translateBackendMessage } from "../src/shared/messages.ts";

describe("batch and serial number messages in Swedish", () => {
  it("translates the fixed messages", () => {
    assert.equal(translateBackendMessage("Give the serial number of every unit"), "Ange serienumret för varje enhet.");
    assert.equal(
      translateBackendMessage(
        "Give the batch number: no batch of the part within its best-before date is in stock at the location",
      ),
      "Ange batchnumret: det finns ingen batch inom bäst före-datum på platsen.",
    );
  });

  it("keeps the number, date and quantity of the dynamic ones", () => {
    assert.equal(translateBackendMessage("HP-58213 is listed twice"), "HP-58213 finns två gånger i listan.");
    assert.equal(
      translateBackendMessage("DOT4-2611 already has the best-before date 2027-01-14"),
      "DOT4-2611 har redan bäst före 2027-01-14. Kontrollera datumet.",
    );
    assert.equal(
      translateBackendMessage("Only 2.5 of OL-2609 is on the work order"),
      "Det finns bara 2,5 av OL-2609 på ordern.",
    );
    assert.equal(
      translateBackendMessage("The lots at 14B must add up to its stock of 6"),
      "Batcherna på 14B ska tillsammans bli saldot där, 6.",
    );
    assert.equal(
      translateBackendMessage("Serial number HP-58213 is already in stock"),
      "Serienumret HP-58213 finns redan i lager.",
    );
  });

  it("still reads a quantity of an untracked part on the order", () => {
    assert.equal(
      translateBackendMessage("Only 3 of this part is on the work order"),
      "Det finns bara 3 av artikeln på ordern.",
    );
  });
});

describe("clock, travel and photo messages in Swedish", () => {
  it("translates them", () => {
    assert.equal(
      translateBackendMessage("The clock on this work order runs for someone else. Pause it first."),
      "Klockan på jobbet går redan för någon annan. Den måste pausas först.",
    );
    assert.equal(
      translateBackendMessage("Travel can be changed until the job is completed. The office adjusts it after that."),
      "Restid och resor kan ändras tills jobbet är klart. Därefter justerar kontoret dem.",
    );
    assert.equal(translateBackendMessage("Photo not found"), "Fotot hittades inte. Det kan redan vara borttaget.");
    assert.equal(translateBackendMessage("At most 24 on one row"), "Högst 24 på en rad.");
  });
});

describe("invoicing, customer and machine messages in Swedish", () => {
  it("translates them", () => {
    assert.equal(
      translateBackendMessage("Every row needs a price before the work order is invoiced"),
      "Alla rader måste ha ett pris innan ordern markeras fakturerad. Sätt priset på raderna som saknar det.",
    );
    assert.equal(
      translateBackendMessage("The machine's customer is archived"),
      "Maskinens kund är arkiverad och kan inte få nya arbetsordrar. Återställ kunden först.",
    );
    assert.equal(translateBackendMessage("It is already archived"), "Den är redan arkiverad.");
    assert.equal(
      translateBackendMessage("Only the office can change hourly_rate, machine_id"),
      "Bara kontoret kan ändra tekniker, uppdrag, maskin, timmar och timpris.",
    );
  });
});

describe("no untranslated English reaches the user", async () => {
  const { looksUntranslated, workshopErrorMessage } = await import("../src/shared/messages.ts");
  const { ApiError } = await import("../src/api/errors.ts");
  it("spots English backend texts and keeps Swedish ones", () => {
    assert.equal(looksUntranslated("The thing is not allowed"), true);
    assert.equal(looksUntranslated("Artikeln hittades inte."), false);
  });
  it("shows the Swedish fallback for an unknown English message or a validation list", () => {
    assert.equal(workshopErrorMessage(new ApiError("x", 409, "Something must be done first"), "Kunde inte spara."), "Kunde inte spara.");
    assert.match(
      workshopErrorMessage(new ApiError("x", 422, [{ loc: ["body", "q"], msg: "Input should be a number" }]), "Kunde inte spara."),
      /^Kunde inte spara\. Kontrollera/,
    );
  });
});
