# Havra: utvecklingslogg

Levande checklista för vidareutvecklingen enligt masterprompten
"Havra Claude Code" (december 2026). Läs den först när arbetet fortsätter.
Hur koden är uppbyggd står i [`PROJECT_GUIDE.md`](PROJECT_GUIDE.md), driften
i [`docs/drift.md`](docs/drift.md).

Senast uppdaterad: 2027-01-02. Gren: `claude/cool-darwin-g4djmd`. Inget
av detta är publicerat i produktion.

## Läget i korthet

| Fas | Läge |
|---|---|
| 1. Stabilisering | Klar |
| 2. Avvikelser, missad debitering, servicemallar, assistent | Klar |
| 3. Kundövergång | Importcentret klart. Fortnox byggt men **ej anslutet**: kräver ett utvecklarkonto |
| 4. Intelligent lagerhantering | Klar |
| 5. Kommersiell beredskap | Kemikalieregister och säkerhetsgenomgång klara. Hemsidan ligger utanför kodbasen och är inte ändrad. Användartider är inte mätta |

## Tillägg enligt "Havra Claude Produktutveckling" (januari 2027)

Gren: `claude/cool-darwin-g4djmd`. Inget är publicerat i produktion.

Allt nytt är frivilliga tillägg som är **avstängda** tills en administratör
slår på dem under Inställningar, Tillägg (`/tillagg`). De har egna adresser
(`/workshop/addons/*`), egna tabeller (`addon_*`) och egna vyer
(`frontend/src/addons/`). Ordervyn, exportknappen, beräkningarna,
inloggningen och de publika sidorna är inte ändrade.

Rört i befintlig kod, bara tillagda rader: menyn får raden "Tillägg" när något
tillägg är på (`app/Layout.tsx`), en adress (`app/AppRoutes.tsx`), en rad i
inställningarna (`settings/SettingsPage.tsx`), svenska texter
(`shared/messages.ts`, `admin/auditLog.ts`), två händelser i ändringsloggen
(`audit/service.py`) och inkopplingen (`all_models.py`, `routers/__init__.py`).

Migration: `d7f2b9c4e6a1`. Skapar bara nya tabeller. Provad på en kopia med
demodata: alla befintliga tabeller och kolumner är identiska före, efter och
efter återställning.

### Fas 1: rätta underlaget

| Del | Vy | Kod | Test |
|---|---|---|---|
| "2 liter saknas på underlaget", med uträkning och källor | `/tillagg/order/<id>/underlag` | `addons/basis.py`, `BasisView.tsx` | `test_addon_basis.py`, `27-addons.spec.ts` |
| Komplettera, markera som inkluderat, avfärda, ångra | samma | samma | dubbeltryck, två administratörer, låst faktura, ändrad retur |
| Be teknikern kontrollera, och svaret | `/tillagg/fragor` | samma | `test_the_technician_is_asked_and_answers` |
| Samma status i Avvikelser och på ordern | `/avvikelser` | `deviations` återanvänd | `test_addon_basis.py` |

Underlaget är det registrerade dokumentet från ekonomisystemet. Finns inget
jämförs med Havras eget. Enheter räknas om bara när det är exakt, annars står
det att omräkningsfaktorn saknas. En komplettering ändrar varken lagret,
Havras underlag eller en skickad faktura: den är en egen rad med egen summa.

### Fas 2: verkstadsflödet (K2, K5, K6, K8, K9)

| Del | Vy | Test |
|---|---|---|
| Registrera med röst, text, skanning, favoriter och senaste. Order och plats syns alltid. Utkast sparas per användare | `/tillagg/order/<id>/registrera` | `addons.test.ts`, `27-addons.spec.ts` (utan täckning, omstart, ett uttag) |
| Väntar, konflikt eller synkad per rad | samma | samma |
| Verklig plats och hemhylla, retur mot ursprungsuttaget | `/tillagg/order/<id>/uttag` | `test_addons.py` |
| Skickat, på väg, mottaget | `/tillagg/sandningar` | `test_goods_on_the_way_are_in_neither_van` |
| Maskinens tidslinje med kvarhållna filter | `/tillagg/maskin` | `test_the_machine_has_one_line_of_time_and_hides_the_economy` |
| Vem betalar vad, garantiärende med kvarvarande anspråk | `/tillagg/order/<id>/betalare`, `/tillagg/garanti` | `test_the_payers_add_up_…`, `test_a_partly_approved_claim_…` |
| Tre frågor om material hålls isär | `/tillagg/order/<id>/fragor` | `test_the_material_check_…`, `test_what_was_not_used_suggests_no_sale` |

Fanns redan: kö för arbete utan täckning, påfyllning per bil (`/lager/pafyllning`),
reservationer, kontroll före fakturering.

### Fas 3: kundbyte och ekonomi (K4, K7)

| Del | Vy | Test |
|---|---|---|
| Gamla nummer, leverantörsnummer, skrivsätt, hylla, nollor. Flera träffar blir ett val | `/tillagg/artiklar` | `test_two_suppliers_with_the_same_number_are_a_choice`, `test_another_spelling_…` |
| Återkommande differens till orsaker, händelser och ny räkning | `/tillagg/differenser` | `test_stock_that_keeps_differing_…` |
| Godkänd version, skickat, mottaget, faktura, kredit | `/tillagg/order/<id>/underlag` | `test_addon_basis.py` |

Fanns redan: provkörning, bekräftad import, ångra som behåller senare
ändringar, samt Fortnoxutkast som aldrig görs två gånger när svaret uteblir
(`test_setup_runs.py`, `test_economy.py`).

### Fas 4: planering, paket och offert (K1, K3, K10)

| Del | Vy | Test |
|---|---|---|
| Hinder, tidigaste start eller vad som saknas, dra och släpp | `/tillagg/planering` | `test_a_late_delivery_hits_the_right_job_…` |
| "Vilka jobb riskerar att bli sena i morgon?" med länkar | knapp på tavlan | `addons.test.ts` |
| Paket per modell, serienummer och intervall, i versioner | `/tillagg/servicepaket`, `/tillagg/order/<id>/paket` | `test_the_serial_number_decides_…`, `test_a_kit_is_planned_whole_…` |
| Offert i versioner, kundens svar, godkänt mot använt | `/tillagg/order/<id>/offert` | `test_a_dearer_part_waits_for_the_customer` |
| Okänd del med foto, möjliga träffar och bekräftelse | `/tillagg/okanda` | `test_an_unknown_part_is_matched_by_a_person_or_stays_unknown` |

Fanns redan: riktad inventering, inköpsförslag med säsong, kemikalier,
assistentens svar och nyckeltalen (`test_count_risk.py`, `test_purchasing.py`,
`test_foresight.py`, `test_chemicals.py`, `test_risk_questions.py`,
`test_insights.py`).

### Fas 5: verifiering

Den sista hela testkörningen pågår. Resultatet förs in här när den är klar.

Demofallen (`27-addons.spec.ts`, inget är hårdkodat för ordernumren):

- **1002:** 3 m hydraulslang ska lastas. Ingen skruvbrist, bilen har 50.
- **1006:** 50 minuter blir en timme eftersom Havra debiterar per påbörjad
  kvart. Vinterkampanjen ligger inte på ordern: en kampanj gäller först när
  kontoret väljer den, och visas då per rad. Uttagen kom från BIL-SARA, och
  2B och 8D visas som hemplatser.
- **1007:** olja och filter från 0999 är historik. Inget finns på underlaget.
- **Zon B:** −225 och −290 kr är −515 kr. Slangen utan etikett står för sig,
  utan värde, och inventeringen väntar på godkännande.

### Checklistan med 17 punkter

| # | Punkt | Vy | Test |
|---|---|---|---|
| 1 | Uttag och retur | `/tillagg/order/<id>/uttag` | `test_addons.py` |
| 2 | Samtidighet | `/tillagg/order/<id>/registrera` | `test_workshop.py`, `27-addons.spec.ts` |
| 3 | Debiteringsregel | ordern, `/tillagg/order/<id>/betalare` | `test_order_prices_and_trace.py`, `test_addons.py` |
| 4 | Isolering och logg | `/andringslogg` | `test_security_sweep.py`, `test_only_the_right_roles_…` |
| 5 | Provimport | `/lagg-upp` | `test_setup_runs.py` |
| 6 | Orderkontroll | `/tillagg/order/<id>/underlag` | `test_addon_basis.py` |
| 7 | Anteckning mot material | `/tillagg/order/<id>/fragor` | `test_what_was_not_used_suggests_no_sale` |
| 8 | Gemensam avvikelselista | `/avvikelser` | `test_deviations.py`, `test_addon_basis.py` |
| 9 | Exportkvitto | `/tillagg/order/<id>/underlag` | `test_addon_basis.py`, `test_economy.py` |
| 10 | Brist inför avresa | `/lager/pafyllning`, `/tillagg/planering` | `test_refill.py`, `test_addons.py` |
| 11 | Riktad omräkning | `/lager`, inventering | `test_count_risk.py` |
| 12 | Okänd vara | `/tillagg/okanda` | `test_addons.py` |
| 13 | Ersättningskedja | `/tillagg/artiklar` | `test_addons.py`, `test_part_numbers.py` |
| 14 | Servicemall | `/tillagg/servicepaket` | `test_addons.py`, `test_service_templates.py` |
| 15 | Prognos och inköp | `/lager`, inköp | `test_purchasing.py`, `test_foresight.py` |
| 16 | Röstregistrering | `/tillagg/order/<id>/registrera` | `addons.test.ts` |
| 17 | Återkoppling och dagslista | `/avvikelser` | `test_deviations.py`, `test_insights.py` |

Mätningar i verklig verksamhet (tid, sökträffar, falsklarm) är **inte
genomförda**. Jämförelser med andra produkter är inte heller gjorda.

### Begränsningar i tilläggen

- Röst tolkas av webbläsaren och kräver oftast anslutning. Textfältet fungerar
  alltid. Riktigt tal i buller är inte provat.
- Ingen text läses ur foton (OCR). Etiketten skrivs av för hand.
- Retur mot ett visst uttag och sändningar kräver anslutning. Den vanliga
  returen på ordern köas som förut.
- Listan Avvikelser får med en ny skillnad när kontrollvyn öppnas.
- Mottaget underlag och faktura skrivs in för hand tills en anslutning finns.
- En artikel har en leverantör i registret.
- Ersättningsnummer har ingen egen giltighetstid eller serienummergräns; den
  gränsen finns på servicepaketen.

### Kräver godkännande, inte gjort

| Ändring | Varför | Påverkar |
|---|---|---|
| Visa "Kontroll av underlag" direkt på ordersidan | Ett steg mindre för kontoret | Ordervyn |
| Stoppa även kontorets godkännande när en dyrare del väntar på kunden | I dag stoppas fakturamarkeringen, och därmed båda exporterna, men inte själva godkännandet | Godkännandet på ordern |
| Låta assistenten svara bara för i morgon | Den svarar i dag om alla jobb med risk | Assistentens befintliga svar |
| Köa retur mot uttag och sändningar utan täckning | Kön känner bara igen befintliga åtgärder | Den gemensamma kön |

## Fas 1: stabilisering

**Implementerat**
- [x] Rabatt på fakturaunderlaget: ordinarie pris, procent, kronor, pris efter
  rabatt, vilka rader den gäller och moms efter rabatt. Samma siffror i
  appen, på servern och i PDF:en. Bara den större av kundens rabatt och
  kampanjen gäller, aldrig båda.
- [x] Historik på ordern över ändrade rabatter och priser.
- [x] Faktisk uttagsplats från lagerboken bredvid ordinarie hyllplats, med
  tekniker, tid, batch, antal och returer.
- [x] Svenska statusar på ett ställe (`frontend/src/shared/`).
- [x] En gemensam tjänst för avvikelser, så att sidan, assistenten och
  fakturakontrollen visar samma siffror.

**Vad felet på order 1006 var:** rabatten räknades rätt men syntes inte, och
uttaget var rätt bokfört på servicebilen medan sidan visade artikelns
ordinarie hylla. Båda var fel i visningen, inte i datan.

**Fanns redan:** kampanjer och kundrabatter, låst pris efter godkännande,
lagerbok där inget skrivs över, sju roller, ändringslogg, offlineläge.

**Filer:** `backend/app/workshop/billing.py`, `material_trace.py`,
`documents.py`, `frontend/src/office/`, `frontend/src/shared/`.
**Migrationer:** inga.

## Fas 2: huvudsaklig konkurrensfördel

**Implementerat**
- [x] Sidan Avvikelser: en post per avvikelse med allvar, plats, ansvarig,
  kommentarer, orsak och historik. Saldot ändras aldrig härifrån.
- [x] Kontroll före fakturering: material som nämns i teknikerns text eller i
  servicemallen men saknas på ordern. Regler läser texten, ingen AI-modell.
- [x] Åtgärder: lägg till, användes inte, ingår i fast pris, avtal, kundens
  eget, annan order. Kontoret måste svara innan ordern godkänns.
- [x] Teknikern får frågan före inlämning, utan priser.
- [x] Möjligt, bekräftat och fakturerat belopp hålls alltid isär.
- [x] Servicemallar med material, alternativ, kontrollpunkter och beräknad tid.
  En mall debiterar ingenting själv.
- [x] Assistenten svarar om glömd debitering, varför ett saldo är fel, vad som
  bör räknas, vilka jobb som riskerar att bli sena, vem som passar ett jobb,
  kommande service, servicebilar och återkommande fel. Källor visas, och den
  säger till när underlag saknas.

**Filer:** `backend/app/workshop/deviations/`, `templates_service.py`,
`backend/app/services/assistant/risk_questions.py`,
`frontend/src/deviations/`, `frontend/src/office/TemplatesPage.tsx`,
`frontend/src/field/`.
**Migrationer:** `d7a2f4c8e1b3`, `e9c3a5f1b7d2`.

## Fas 3: kundövergång

**Implementerat**
- [x] Import och integrationer: provkörning, rättning och överhoppade rader på
  sidan, varningar, skydd mot att samma fil läses in två gånger, historik med
  lagret före och efter, ångra och export.
- [x] En tabell i appen över vad som stöds för Winbas, Pyramid, Fortnox och
  egna listor, och vad som inte gör det.
- [x] Fortnox efter deras dokumentation: anslutning med PKCE, krypterade
  nycklar, hämta kunder och artiklar, skapa fakturautkast. En order kan bara
  skickas en gång, även om svaret uteblir. Faktura skickas aldrig av appen.

**Fanns redan:** inläsning av artiklar, kunder och maskiner från Winbas,
Pyramid och Excel med kolumnförslag och svenska decimaltal.

**Filer:** `backend/app/workshop/setup_import.py`, `setup_runs.py`,
`economy/`, `frontend/src/setup/`.
**Migrationer:** `f4b8d2e6a1c9`, `a7c1e9d3f5b2`.

## Fas 4: intelligent lagerhantering

**Implementerat**
- [x] Rekommenderad inventering med poäng och skäl i ord, och analys av vad
  inventeringarna har visat.
- [x] Servicebilar: plocklista för flera dagar där samma vara bara lovas till
  ett jobb, alternativa platser, saknat och oanvänt material.
- [x] Leverantörers prisfiler: ändrar bara egna artiklar, går att ångra.
  Utgångna artiklar och ersättningsnummer. Prishistorik och vilka maskiner en
  artikel har använts på.
- [x] Inköpsförslag med orsak, takt, datum då lagret tar slut, sista
  beställningsdag och kostnad. En beställning skickas alltid av en person.
- [x] Verksamhetsinsikter och rapporten "Värdet av Havra".

**Fanns redan:** inventering med separat godkännande, inköpsordrar,
miniminivåer, flera artikelnummer per artikel, troliga behov av reservdelar.

**Filer:** `backend/app/workshop/count_risk.py`, `refill_service.py`,
`supplier_prices.py`, `part_history.py`, `purchase_plan.py`, `insights.py`,
`frontend/src/warehouse/`.
**Migrationer:** `b5d9f2a7c4e1`.

## Fas 5: kommersiell beredskap

**Implementerat**
- [x] Kemikalieregister: säkerhetsdatablad med datum, källa och versioner,
  batcher, mängd, plats och påminnelser. Faror, förvaring och skydd är bara
  det en person har läst i bladet. Assistenten svarar med samma text och
  frågar aldrig språkmodellen. Registret är ingen garanti för att lagens krav
  är uppfyllda, och sidan säger det.
- [x] Alla adresser i API:t provas automatiskt: utan inloggning blir svaret
  401, och ett främmande företag får inget och ändrar inget
  (`backend/tests/test_security_sweep.py`).
- [x] Lagerboken summeras mot saldona i ett test, även per batch.
- [x] Servicemallar som skapas, ändras och arkiveras finns i ändringsloggen
  med tidigare och nytt värde.
- [x] Felloggen i produktion innehåller inte längre värden ur databasen.
- [x] Säkerhetskopia av databas och filer togs och återställdes i en egen
  databas; antal rader, lagersaldo och filer stämde.

**Fanns redan:** korta sessioner med roterande nycklar, spärr vid felaktiga
inloggningar, skydd mot dubbelregistrering, radlås vid samtidiga ändringar,
kontroll av filtyp, dagliga säkerhetskopior, vägledning för nya användare.

**Filer:** `backend/app/workshop/chemicals.py`,
`backend/app/services/assistant/chemical_questions.py`,
`backend/app/core/logging.py`, `frontend/src/warehouse/ChemicalsTab.tsx`.
**Migrationer:** `c6e1a4b8d2f7`.

## Tester

Körda 2026-12-29 på den här grenen:

| Vad | Resultat |
|---|---|
| Serverns tester (`pytest`, mot PostgreSQL) | 1 674 godkända. 2 kräver en lokal språkmodell och kördes inte |
| Frontendens tester (`npm test`) | 593 godkända |
| Hela flöden i webbläsaren (`npm run e2e`, dator och telefon) | 73 godkända |
| Typkontroll, lint (`tsc`, `oxlint`, `ruff`) | Utan anmärkningar |
| Migrationer upp, ner och upp igen, och `alembic check` | Godkända |
| Produktionsbygge | Godkänt |

Hastighet, mätt på utvecklingsmaskinen med 20 000 artiklar, 5 000 ordrar och
60 000 uttag: nyckeltalen 3,4 s (7,3 s före ändringen), avvikelserna 2,9 s,
rekommenderad inventering 2,9 s, inköpsförslagen 2,2 s. Hela artikellistan tar
5,4 s och är 17 MB; den hämtas som förut och är det första att förbättra för så
stora lager.

### De 25 scenarierna i masterprompten

| # | Scenario | Test |
|---|---|---|
| 1–3 | Uttag ur servicebil, rätt plats, rätt order | `test_locations.py`, `test_order_prices_and_trace.py` |
| 4 | Samma uttag registreras inte dubbelt | `test_offline_sync.py`, `test_deviations.py` |
| 5 | Retur återställer saldot | `test_locations.py`, `test_lots.py` |
| 6–8 | Inventering, okänd vara, inte godkänna sin egen räkning | `test_stock_counts.py` |
| 9–10 | Material i anteckningen saknas på ordern och ger varning | `test_deviations.py`, `test_deviation_notes.py` |
| 11 | Fast pris ger ingen felaktig debitering | `test_service_templates.py`, `test_deviations.py` |
| 12–13 | Rabatt, moms och avrundning | `test_order_prices_and_trace.py`, `test_billing.py` |
| 14 | Gammalt artikelnummer hittas | `test_part_numbers.py`, `frontend/tests/partSearch.test.ts` |
| 15–18 | Svenska decimaltal, dubbletter, provkörning, ångra | `test_setup_import.py`, `test_setup_runs.py` |
| 19 | Samtidiga uttag | `test_workshop.py` |
| 20 | Ett annat företags data | `test_security_sweep.py` och test i varje område |
| 21 | Assistenten visar bara det rollen får se | `test_assistant.py`, `test_risk_questions.py` |
| 22 | Integrationsfel ger ingen dubbel faktura | `test_economy.py`, `test_reliability.py` |
| 23 | Ingen fakturering utan godkännande | `test_order_review.py` |
| 24 | Offlineändringar en gång | `test_offline_sync.py`, `e2e/3-offline.spec.ts` |
| 25 | Lagerbok mot saldo | `test_security_sweep.py` |

## Begränsningar

**Data och regler**
- Importen är provad med egna exempelfiler, inte med riktiga exporter från
  Winbas, Pyramid eller Fortnox. Provkör alltid med kundens egen fil först.
- Går inte att läsa in: lagerplatser som egen lista, batcher, prislistor per
  kund, service- och maskinhistorik, arbetsordrar, inköpsordrar,
  lagertransaktioner och dokument.
- En ångring kan inte ångras, och en artikel som fått ingående saldo blir kvar
  med saldot 0. Själva filen sparas inte.
- En prisfil lägger aldrig till nya artiklar, och en artikel har en
  leverantör.
- Appen säger aldrig att en reservdel passar en maskin, bara att den har
  använts på den.
- Service visas som kommande efter datum, inte efter mätarställning.
- Säsong i inköpsförslagen kräver ett helt års historik. Tiden för en
  inventering uppskattas först när det finns tillräckligt många räkningar.
- Listan över trögrörligt visar de 50 artiklar som binder mest pengar, över
  500 kr. Planerat material som bara delvis har tagits ut flaggas inte.
- Fast pris sätts av kontoret; mallen säger bara att materialet ingår.
- Felaktiga artikelnummer rapporteras av en person eller kommer ur en prisfil.
- Säkerhetsdatablad hämtas inte automatiskt.

**Siffror**
- Besparingar räknas aldrig ut. Sparad tid visas bara från minuter som
  användaren själv skriver in, och betalt belopp kräver ett anslutet
  ekonomisystem.

**Annat**
- Kontrollpunkter och teknikerns materialkontroll kräver täckning.
- Målen under 10 sekunder för ett uttag och under 15 sekunder för att hitta en
  artikel är **inte mätta** med användare och ska inte presenteras som
  uppnådda.
- Den fristående demon och provversionen på webbplatsen är en egen kopia av
  servern (grenen `demo-port`) och saknar det nya tills det förs över.
- Hemsidan ligger inte i den här kodbasen. Texterna i avsnitt 19 är inte
  införda.

## Saknade uppgifter från externa tjänster

| Tjänst | Vad som behövs |
|---|---|
| Fortnox | Utvecklarkonto och app: `FORTNOX_CLIENT_ID`, `FORTNOX_CLIENT_SECRET`, `FORTNOX_REDIRECT_URL`, och en egen `INTEGRATION_SECRET_KEY`. Därefter provas allt mot ett testföretag innan det kallas anslutet. Kreditering görs för hand i Fortnox |
| Pyramid | API-uppgifter eller en riktig exportfil. Tills dess går det med filer |
| Winbas | En riktig exportfil |
| Yamaha, Husqvarna med flera | Avtal om artikeldata. Prisfiler går att läsa in |

## Nästa steg

1. Granska och godkänn ändringarna, och publicera dem.
2. Skaffa Fortnox utvecklarkonto och prova mot ett testföretag.
3. Prova importen med en riktig fil från Winbas eller Pyramid.
4. Mät uttag och sökning med riktiga tekniker.
5. För över det nya till demon, och uppdatera hemsidans texter med vad som är
   tillgängligt, beta och på väg.
