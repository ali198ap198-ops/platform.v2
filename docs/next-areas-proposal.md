# Förslag: nästa utvecklingsområden för Workshop

Status: förslag, ingenting här är implementerat. Underlaget bygger på koden i
`main` (`c386aaf`) och på en genomgång av hela flödet mot en riktig backend.
Större funktioner kräver produktbeslut och godkänd schemaändring innan de
byggs (se `PROJECT_GUIDE.md`, avsnitt 7).

## 1. Sammanfattning och prioritering

| Prio | Förslag | Verksamhetsnytta | Migration | Produktbeslut | Storlek |
|---|---|---|---|---|---|
| 1 | Lagerhistorik per artikel | Hög: svarar på "varför är saldot X?" | Nej (index rekommenderas) | Nej | S–M |
| 2 | Retur av uttag och rättelse av inleverans som motpost | Hög: fel och oanvänt material kan hanteras utan att historik skrivs över | Ja | Ja | M |
| 3 | Avsluta arbetsorder | Hög: uttag hamnar inte på färdiga ordrar | Ja | Ja (återöppning) | S–M |
| 4 | Granskningskommentar och valfri fyra-ögon-regel | Medel: bättre revision | Ja (kommentar) | Ja | S |
| 5 | Startsaldo som spårbar rörelse | Medel: komplett historik från dag ett | Nej eller liten | Ja | S |
| 6 | Beställningspunkt per artikel | Medel: rätt varningar för lågt saldo | Ja | Nej | S |
| 7 | Redigera och inaktivera artiklar | Medel: idag kan namn och beskrivning inte ändras | Ja (inaktivering) | Ja | S–M |
| 8 | Lagerplats | Medel: avvikelser per plats (fas 3) | Ja | Ja | M–L |
| 9 | Leverantör och inköpsorder | Låg idag: fritextreferensen räcker | Ja | Ja | L |
| 10 | AI över verkstadsdata | Medel: tolkning av avvikelser (fas 3) | Nej | Ja (datagränser) | M |

Rekommenderad ordning: **1 → 3 → 2 → 4**, därefter 5–7.
- **1** kräver inga beslut och gör de andra lättare att följa upp.
- **3** är litet och förhindrar fel direkt.
- **2** är det viktigaste för lagerprecisionen, men kräver flest beslut.

## 2. Inventeringsavvikelser och korrigeringar

### Vad som finns

- **Avvikelser upptäcks bara genom räkning.** En avstämning sparar förväntat
  saldo, läst under radlås, och räknat antal.
- **Saldot ändras bara vid godkännande** av en kundadministratör, efter en
  bekräftelse. Godkännandet avvisas om saldot har ändrats sedan räkningen.
- **Vem och när sparas:** vem som räknade (`created_by`), vem som granskade
  (`reviewed_by`) och när (`reviewed_at`).
- **Inget skrivs över:** inleveranser, uttag och avstämningar ändras eller
  raderas aldrig. Workshop-API:t saknar PUT, PATCH och DELETE.
- **Saldot kan inte bli negativt** (CHECK i databasen, 409 vid uttag).
- **Lågt saldo** syns på översikten med en fast gräns på 5 för alla
  artiklar.

### Vad som saknas

- **Ingen samlad historik per artikel.** För att förstå ett saldo måste
  man jämföra fyra listor manuellt.
- **Fel kan inte rättas där de uppstod:**
  - en felaktig inleverans eller ett felaktigt uttag kan bara rättas via en
    avstämning, som inte pekar på originalposten;
  - avvikelsen hamnar då i statistiken som om den vore en hyllavvikelse.
- **Ingen retur av oanvänt material** från en arbetsorder.
- **Ingen motivering** vid godkännande eller avslag, och samma person kan
  både räkna och godkänna.
- **Startsaldot är ingen rörelse.** Det sparas utan egen rörelse, så
  historiken börjar inte på noll.

### Förslag 1: lagerhistorik per artikel (ingen migration)

- **Endpoint:** `GET /workshop/parts/{id}/movements`, med `VIEW_DATA`.
  - Slår ihop inleveranser (+), uttag (−, med arbetsorder) och godkända
    avstämningar (justering = räknat − förväntat), sorterat på tidpunkt.
  - Varje rad har typ, antal, användare, tidpunkt och referens, och ett
    löpande saldo räknat bakåt från nuvarande saldo.
  - Avslagna och väntande avstämningar visas som händelser utan
    saldoeffekt.
- **Startsaldo:** eftersom det inte är en rörelse visas raden "Startsaldo
  (ej spårat)" som skillnaden, tills förslag 5 är byggt.
- **Frontend:** panelen "Lagerhistorik" i `PartsTab`, bredvid
  nummerhistoriken.
- **Index:** `(tenant_id, part_id, created_at)` på `part_withdrawals` och
  `stock_receipts`. Bara index, ingen dataändring, men det är en migration
  och kräver godkännande. Utan index fungerar det för små volymer.
- **Tester:**
  - ordning och summor, där nuvarande saldo = startsaldo + inleveranser −
    uttag + justeringar;
  - tenant-isolering och 404 för en artikel från en annan tenant;
  - alla tre roller kan läsa, och platform_admin nekas;
  - en äldre avstämning med `created_by` NULL.

### Förslag 2: motpost för inleverans och uttag (migration och produktbeslut)

Historiken ska aldrig skrivas över. En rättelse blir därför en **ny post som
pekar på originalet**, och originalet ändras aldrig.

| Alternativ | Beskrivning | Bedömning |
|---|---|---|
| A. Motpost per typ (rekommenderas) | `stock_receipt_reversals` med referens till inleveransen och `withdrawal_returns` med referens till uttaget och arbetsordern. Båda har antal, orsak, användare, tid och idempotensnyckel. | Tydlig koppling och enkel revision. Retur av oanvänt material blir en naturlig del. |
| B. Gemensam rörelsetabell | En `stock_adjustments` med typ och valfri referens. | Flexibel, men svagare constraints och mer logik i koden. |
| C. Rättelse via avstämning med referens | Avstämningen får en valfri referens till inleveransen eller uttaget. | Minst kod, men blandar ihop registreringsfel och hyllavvikelser. |
| D. Makulering | Originalet markeras som makulerat och saldot återställs. | Ändrar en befintlig post. **Avråds.** |

Regler för alternativ A:
- **Antal:** högst det som återstår av originalet. Summan av motposter får
  inte överstiga originalet, och det kontrolleras under radlås.
- **Saldo:** ändras i samma transaktion och under samma radlås som idag.
  Saldot får aldrig bli negativt.
- **Spårbarhet:** orsak (fritext) är obligatorisk. Användare och tidpunkt
  tas från sessionen.
- **Idempotens:** samma mönster som för inleveranser, `UNIQUE (tenant_id,
  idempotency_key)`.

**Behörigheter, förslag:**
- **Retur av uttag:** `REGISTER_WITHDRAWALS`, eftersom teknikern lämnar
  tillbaka material.
- **Rättelse av inleverans:** `MANAGE_WORKSHOP`.
- **Produktbeslut:** ska en rättelse kräva granskning, som avstämningar?
  Det är enklast att börja utan granskning och med full spårbarhet.

**Tester:**
- delvis och full retur, och att en retur över återstoden ger 409;
- en retur till en artikel eller ett uttag i en annan tenant ger 404;
- samtidiga returer av samma uttag;
- idempotens;
- att originalet är oförändrat;
- behörighet per roll;
- migrationen upp och ned på en kopia med befintliga data.

### Förslag 4: granskningskommentar och fyra-ögon-regel

- `reconciliations.review_note` (nullable). Den visas under "Granskad av"
  och krävs vid avslag, enligt förslaget.
- Fyra-ögon-regel, valfri per kundmiljö: den som räknat får inte granska,
  vilket ger 409 med en tydlig text. Det kräver ett beslut, eftersom en
  liten kundmiljö kan ha en enda administratör.

### Förslag 5: startsaldo som spårbar rörelse

Två möjligheter:
1. `create_part` skapar en inleverans med referensen "Startsaldo" när
   startsaldot är större än 0. Det kräver ingen migration, men ändrar
   inleveransernas innebörd.
2. En egen rörelsetyp, om förslag 2B väljs.

Befintliga artiklar får inget retroaktivt startsaldo. Historiken visar
"Startsaldo (ej spårat)".

## 3. Arbetsorder

### Vad som finns

- Ordernummer (unikt per tenant) och valfri beskrivning, skapad av
  kundadministratör.
- Status finns i databasen, men den är alltid `open` ("Öppen").
- Uttag knyts alltid till en arbetsorder. Arbetsordrar visar sina uttag
  ("Visa (n)").

### Vad som saknas

- **Livscykel:** det finns ingen endpoint som ändrar status. En arbetsorder
  kan inte avslutas, och uttag tas emot på alla ordrar.
- **Historik:** vem som skapade en arbetsorder sparas inte. Det saknas fält
  för skapare, avslutad av och avslutad när.
- **Redigering:** beskrivningen kan inte ändras.
- Ingen koppling till kund, fordon eller objekt, och ingen tid eller
  kostnad. Det är inte efterfrågat ännu och föreslås inte nu.

### Förslag 3: avsluta arbetsorder (migration och produktbeslut)

- **Schema:**
  - `status` med CHECK `IN ('open', 'closed')`;
  - `created_by` (nullable, NULL för befintliga rader, som för
    avstämningar);
  - `closed_by` och `closed_at` (nullable).
- **Befintliga rader:** de får status `open`. Preflight-kontrollen avbryter
  om det finns andra statusvärden.
- **API:** `POST /workshop/work-orders/{id}/close`, med `MANAGE_WORKSHOP`
  och radlås. Att avsluta en redan stängd order ger 409.
- **Uttag:** ett uttag mot en stängd order ger 409, kontrollerat under
  samma lås.
- **Produktbeslut:** får en avslutad order öppnas igen, och av vem? Får man
  göra retur (förslag 2) mot en stängd order? Förslaget är ja, eftersom
  oanvänt material ofta kommer tillbaka efteråt.
- **Frontend:**
  - en knapp "Avsluta" med bekräftelse, i samma mönster som granskningen;
  - stängda ordrar visas i listan men inte i uttagsformuläret;
  - Översikt visar bara öppna ordrar, vilket den redan gör.
- **Tester:**
  - avslut, dubbelt avslut och uttag mot en stängd order;
  - ett samtidigt uttag och avslut;
  - tenant-isolering och behörighet per roll;
  - migrationen med befintliga ordrar.

## 4. Materialflödet från inleverans till uttag

### Vad som finns

```text
Artikel (startsaldo) → Inleverans (+, referens) → Saldo → Uttag (−, arbetsorder)
                                                    ↑
                                Avstämning (räkning → godkännande = justering)
```

### Luckor, i prioritetsordning

1. **Retur och rättelse**, se förslag 2. Det är den största luckan för
   lagerprecisionen.
2. **Historik per artikel**, se förslag 1.
3. **Stängda arbetsordrar**, se förslag 3.
4. **Beställningspunkt per artikel**, förslag 6. Den fasta gränsen 5 är fel
   både för förbrukningsartiklar och för dyra reservdelar. Förslaget är en
   nullable `reorder_level` på artiklar, där översikten använder den gränsen
   och annars 5.
5. **Redigera och inaktivera artiklar**, förslag 7. Namn och beskrivning
   kan inte ändras, och artiklar kan inte tas ur bruk.
   - Förslaget är en ändringslogg i samma stil som `part_numbers`, och
     `is_active` med spärr för nya uttag och inleveranser.
   - Inaktivering och nummerhistorik behöver samspela: ett pensionerat
     nummer kan redan återanvändas.
6. **Lagerplats** finns redan i fas 3 i roadmapen. Den kräver schemaändring
   och beslut om en eller flera platser per artikel.
7. **Leverantör och inköpsorder:**
   - Idag räcker fritextreferensen på inleveransen, till exempel följesedel
     eller inköpsordernummer.
   - En leverantörs- eller inköpsordermodell behövs först när någon av
     följande efterfrågas:
     - jämförelse mellan beställt och levererat antal;
     - inköpspriser och lagervärde;
     - integration med ERP (roadmapen "Later").
   - Förslag: bygg inte detta nu.

## 5. Vad som ger mest verksamhetsnytta

1. **Förtroende för saldot:** en artikels historik (1) och rätt sätt att
   rätta fel (2). Utan dem blir varje avvikelse en avstämning, och
   avvikelsestatistiken blir missvisande.
2. **Färre felregistreringar:** stängda arbetsordrar (3) och
   beställningspunkt per artikel (6).
3. **Revision:** granskningskommentar och fyra-ögon-regel (4), samt
   startsaldo som rörelse (5).
4. **Analys (fas 3):** avvikelser per artikel, användare och plats, och AI
   som tolkar dem lokalt. Det bygger på att 1–3 finns, annars analyseras
   ofullständiga data.

## 6. Beslut som behövs

| Beslut | Påverkar |
|---|---|
| Motpost per typ (A) eller gemensam rörelsetabell (B)? | Förslag 2 och 5 |
| Ska rättelser och returer granskas? | Förslag 2 |
| Vem får returnera uttag: tekniker eller bara administratör? | Förslag 2 |
| Får avslutade arbetsordrar öppnas igen? | Förslag 3 |
| Ska fyra-ögon-regeln gälla, och per kundmiljö? | Förslag 4 |
| Ska startsaldot bli en inleverans? | Förslag 5 |
| Godkänns indexmigrationen för historiken? | Förslag 1 |
