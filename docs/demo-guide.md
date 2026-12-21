# Demo- och testguide för Fältkoll

Guiden visar hur man startar en demomiljö och går igenom Fältkoll som
tekniker, kontor, lager och administratör: från att teknikern öppnar jobbet
i mobilen till att ordern är fakturerad och lagret inventerat, med och utan
täckning. Varje avsnitt säger vad som ska hända. Texter inom citattecken är
exakt det som står i appen.

Guiden beskriver bara det som finns i koden. Tekniska detaljer finns i
[`PROJECT_GUIDE.md`](../PROJECT_GUIDE.md), och driften av en riktig server i
[`drift.md`](drift.md).

> **Använd aldrig riktiga kunduppgifter eller en databas med riktiga data i
> en demo.** Allt i demoföretaget är påhittat, telefonnumren ligger i
> serien som är reserverad för fiktion (070-174 06 xx), och lösenordet
> `Demo1234!` är offentligt.

## 1. Starta demomiljön

### 1.1 Krav

Python 3.13, PostgreSQL 17 och Node.js 22. Ollama behövs bara för
AI-assistenten, som inte ingår i demon.

### 1.2 Databas och demodata

Använd en egen databas för demon, aldrig utvecklings-, test- eller
produktionsdatabasen.

```sh
createdb faltkoll_demo
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
export DATABASE_URL=postgresql+psycopg://<användare>:<lösenord>@localhost:5432/faltkoll_demo
alembic upgrade head
python create_demo_data.py
```

`create_demo_data.py` kör bara med `ENVIRONMENT=development` (standard)
och vägrar om demoföretaget redan finns. Vill du börja om: ta bort
databasen, skapa den igen och kör de två sista raderna på nytt.

### 1.3 Starta appen som i produktion

Offline och installation på hemskärmen fungerar bara i ett produktionsbygge.
Kör API:t under `/api`, som bakom Caddy i produktion, och appen med
`vite preview`:

```sh
# Terminal 1, i backend/ med samma DATABASE_URL
API_ROOT_PATH=/api uvicorn app.main:app --port 8000

# Terminal 2, i frontend/
npm ci
VITE_API_URL=/api npx vite build --config e2e/vite.e2e.config.ts
npx vite preview --config e2e/vite.e2e.config.ts
```

Öppna <http://localhost:4173>. För att bara titta på skärmarna räcker
`uvicorn app.main:app --reload` och `npm run dev` (<http://localhost:5173>),
men då finns ingen offline.

### 1.4 Telefon eller dator

Teknikerns och lagrets vyer är byggda för mobilen. På datorn: öppna
webbläsarens utvecklarverktyg och välj mobilvy (till exempel 390 × 844).
Kontoret och administratören visas bäst i vanlig storlek.

En riktig telefon behöver HTTPS för kameran, offline och installationen på
hemskärmen (webbläsare tillåter dem bara på `localhost` och HTTPS). Kör då
hela stacken med en domän enligt [`drift.md`](drift.md), och lägg in
demodatan i en separat demoinstallation, aldrig i produktion. Utan kamera
går det alltid att skriva koden.

## 2. Demoföretaget

Företaget heter **Demoverkstad**. Alla loggar in med `Demo1234!`.

| Inloggning | Roll | Startsida |
|---|---|---|
| `patrik@demo.se` | Tekniker, Servicebil Patrik | Mina jobb |
| `sara@demo.se` | Tekniker, Servicebil Sara | Mina jobb |
| `kontor@demo.se` | Kontor | Arbetsordrar |
| `lager@demo.se` | Lager | Lager (Mina jobb finns i menyn, lagret tar också uttag till order) |
| `admin@demo.se` | Administratör: ser och får göra allt, även teknikerns Mina jobb | Arbetsordrar |
| `revisor@demo.se` | Läsare (t.ex. revisor eller ägare): ser allt, ändrar inget | Arbetsordrar |

Det finns:

- **Kunder:** Ekholms Åkeri AB (kundnummer 10045, eget timpris 850 kr och
  10 % rabatt på reservdelar), Lindqvist Lantbruk (10112) och Bygg & Mark
  Norden AB (inget kundnummer än).
- **Maskiner:** MK-0877 Scania R450 och MK-1042 Volvo L60H (Ekholm),
  MK-1310 John Deere 6155R (Lindqvist), MK-0951 Toyota Hilux (Bygg & Mark).
- **Priser:** 895 kr/h, framkörning 495 kr, milersättning 6,50 kr/km,
  moms 25 %. Restid debiteras med timpriset.
- **Arbetsordrar:**

  | Order | Maskin | Vad | Tekniker | Läge |
  |---|---|---|---|---|
  | 1000 | MK-0877 | Bromsbelägg fram | Patrik | Fakturerad (historik på maskinkortet) |
  | 1001 | MK-0877 | Gnissel från bromsar fram | Patrik | Ny, hög prioritet, idag |
  | 1002 | MK-1310 | Läckage hydraulik | Patrik | Ny, imorgon |
  | 1003 | MK-0951 | Service 90 000 km, glödlampa | Sara | Ny, idag |
  | 1004 | MK-1042 | Varningslampa luftfilter | ingen | Ledig, utan dag |
  | 1005 | MK-1042 | Skopan sjunker | ingen | Ledig, akut, idag |
  | 1006 | MK-1310 | Oljebyte | Sara | Klar, väntar på fakturering |

- **Lager:** Huvudlager med Zon A (förbrukning, hyllorna 1A, 1C, 2A, 2B och
  3A) och Zon B (reservdelar, 8D, 11A, 14B och 16C), och en servicebil per
  tekniker, påfylld från hyllorna. Tolv artiklar med EAN-koder, bland dem
  bromsbelägg `7350012440152`, oljefilter `7350012406103` och skruv M8×25
  (`7350012908256`, och förpackningen om 100 st `7350012908997`). Bromsvätska
  och motorolja följs per batch med bäst före-datum (en batch är utgången),
  hydraulpumpen per serienummer, och lös olja och slang säljs per liter och
  meter.
- **Inventering:** "Inventering zon B", räknad av lagret, med två
  differenser och en okänd vara (en blå hydraulslang), som väntar på
  administratörens granskning.

Första gången någon loggar in på en enhet visar appen kortet "Ny här?".
"Visa" öppnar "Så funkar det": rollens vanliga arbete i några steg och en
ordlista med branschorden. Frågetecknet i toppraden öppnar den när som
helst.

## 3. Tio minuter: från jobb till faktura

Den korta demon, till exempel för en verkstad som använder Pyramid.

1. **Teknikern** (`patrik@demo.se`, i mobilen). "Mina jobb" visar idag
   överst: order 1001 med "Hög" prioritet. Öppna den.
   - Kundens namn, telefon (ring med ett tryck) och adress (öppnar kartan),
     maskinkortet MK-0877 och "Maskinhistorik" med bromsjobbet 1000.
   - Klockan går inte: "Klockan startar när du trycker på Påbörja."
2. Tryck **Påbörja**. Klockan går.
3. **Artikel:** skanna eller skriv `7350012440152` i sökfältet och tryck
   Enter. Bromsbelägg sats fram läggs på ordern och dras från Patriks bil.
4. **Restid:** under "Restid och resor" tryck "Lägg till restid eller resa",
   skriv 0,5 h och "Enköping t/r", och tryck "Lägg till restid".
5. **Foto:** under Foton, tryck "Ta foto" (typen är Skada; tryck på
   "Typ" för att byta eller skriva en bildtext). Det syns på ordern
   och på maskinkortet.
6. **Text:** skriv eller diktera vad som är gjort under "Utfört arbete".
   Texten sparas av sig själv.
7. Tryck **"Klar – skicka till fakturering"**. Svaret: "Klart! Ordern
   ligger nu hos kontoret för fakturering." Tiden debiteras per påbörjad
   kvart.
8. **Kontoret** (`kontor@demo.se`, på datorn). Under "Klara att fakturera"
   ligger 1001 och 1006. Öppna 1001.
   - Underlaget har arbete, restid och belägg, med Ekholms timpris 850 kr
     och 10 % rabatt på belägget, moms och "Att betala".
   - Pennan vid en rad ändrar antal eller pris på just den ordern. Varje
     ändring sparas i ändringsloggen med före och efter.
   - "Fakturaunderlag (PDF)" och "Servicerapport (PDF)" laddar ner
     dokumenten.
   - **"Markera fakturerad"** låser underlaget: "Markerad som fakturerad.
     Underlaget är låst."
9. **Pyramid:** Arbetsordrar › Pyramid › Fakturaunderlag. Den fakturerade
   ordern finns med i filen till Pyramid, och varje order kommer med en
   gång. Filen sparas under Körningar.

Poängen för Patrik: teknikern gör inget extra steg jämfört med i dag, och
kontoret får ett färdigt underlag i stället för en lapp.

## 4. Utan täckning

Kräver produktionsbygget (avsnitt 1.3).

1. Logga in som `sara@demo.se` i mobilen med nät, och öppna "Mina jobb"
   en gång. Appen och Saras jobb sparas nu på telefonen. I Chrome och
   Safari kan appen läggas till på hemskärmen.
2. Stäng av nätet (flygplansläge, eller "Offline" i utvecklarverktygen).
3. Stäng appen och öppna den igen. Den startar ändå, och toppraden visar
   "Offline".
4. Öppna order 1003 och tryck Påbörja, lägg till en artikel, restid, ett
   foto och text. Varje ändring visas direkt med "Väntar på täckning", och
   toppraden räknar "Offline · 5 väntar". Tryck på den för listan.
5. Slå på nätet. Ändringarna skickas i ordning, med tiderna då knapparna
   trycktes, och "väntar" försvinner. Logga in som kontoret: allt finns på
   order 1003, en gång.

Vad som händer vid krockar:

- Artiklar, resor, foton och inventeringsrader från flera telefoner läggs
  ihop; inget skrivs över.
- Skriver två personer arbetstext samtidigt gäller den som skrevs sist, och
  den andra sparas under "Tidigare versioner av texten" på ordern.
- En ändring som servern inte tar emot (till exempel ett jobb som kontoret
  har hunnit fakturera) stannar som "ej sparad" med orsaken, och kan
  skickas igen eller tas bort.
- Försvinner ett svar på vägen skickas ändringen igen med samma nyckel, och
  servern svarar med det den redan har gjort i stället för att göra det två
  gånger.

Utloggning med väntande ändringar frågar först ("Logga ut ändå").

## 5. Lagret

Som `lager@demo.se` (Lager):

- **Översikt:** bara det som behöver göras: under miniminivå, flaggade
  platser, inventeringar att godkänna, utgångna och snart utgångna
  batcher, och lagervärdet som CSV eller Excel. Flikarna är Översikt,
  Artiklar, Ta emot varor och Inventering; resten finns under "Mer".
- **Artiklar:** artikelkortet med streckkoder, priser, saldo per plats och
  batch, och lagerhistoriken rad för rad.
- **Ta emot varor:** registrera inkommande gods till en hylla eller direkt till
  en arbetsorder, med batch och bäst före där artikeln kräver det.
- **Flytta varor** (under Mer): fyll på en servicebil från en hylla. Batcher tas i ordningen
  först utgående och hoppar över utgångna.
- **Inventering:**
  1. Starta en "Hel inventering" av Zon A (gärna blind, så att den som
     räknar inte ser saldot).
  2. Räkna plats för plats med − och + eller "0 här", och tryck "Spara
     räkning". Fler kan räkna samtidigt; allt läggs ihop.
  3. "Skicka till granskning" när allt är räknat.
  4. Det fungerar också utan täckning: räkningen sparas på telefonen och
     skickas när nätet kommer tillbaka.

Som `admin@demo.se`, Lager › Inventering:

- Granska "Inventering zon B": förväntat, räknat, differens och värde per
  rad, med orsak. Koppla den okända hydraulslangen till artikeln 50-1212
  eller avfärda den. "Godkänn inventeringen" och "Bekräfta godkännande"
  justerar saldot i lagerboken.
- Den som har räknat en inventering kan aldrig godkänna den, inte ens en
  administratör; godkännandet kräver en andra person.

## 6. Administratören

Som `admin@demo.se`:

- **Användare:** lägg upp användare med roll, byt lösenord och avaktivera.
  En avaktiverad användare loggas ut överallt.
- **Ändringslogg:** vem som har ändrat användare, priser, underlag,
  fakturerat och godkänt, och när.
- **Arbetsordrar › Företaget:** loggan, företagsuppgifterna och priserna,
  sparade med en knapp. Ett pris på ordern går före kundens, och kundens
  före företagets.
- **Arbetsordrar › Schema** (`kontor@demo.se`): veckan med en rad per
  tekniker. Dra 1004 från "Att planera" till Sara en dag, eller tryck på
  jobbet och välj tekniker och dag. Kuvertet vid dagen skickar dagens
  arbetsordrar som PDF till teknikerna (i demon bara till loggen).
- **Lägg upp lagret** (även för `lager@demo.se` och `kontor@demo.se`): välj
  en Excel- eller CSV-fil med artiklar, kunder eller maskiner, till exempel
  en export från Winbas eller Pyramid. Appen gissar vad filen är och vilken
  kolumn som är vad, visar vad som blir nytt och ändrat och vilka rader som
  är fel, och lägger in allt med en knapp. Nya artiklar får sitt saldo som
  startsaldo; maskiner kopplas till ägaren och en okänd ägare läggs till som
  kund. Mallar finns att ladda ner för den som inte har någon fil.

## 7. Det som ännu inte finns

- Pyramid är filer: kontoret flyttar filerna mellan systemen. Kolumnerna i
  inställningarna är en början tills Pyramids importformat är känt.
- Inloggning kräver nät; en telefon där någon är inloggad öppnar appen utan
  nät.
- Foton som redan finns på servern och PDF:er sparas inte på telefonen.
- AI-assistenten svarar bara utifrån uppladdade PDF-dokument, inte utifrån
  verkstadens data.

Hela listan står i `PROJECT_GUIDE.md`, avsnitt 6.

## 8. Efter demon

Ta bort demodatabasen (`dropdb faltkoll_demo`). Demoföretaget får aldrig
läggas i en produktionsdatabas: lösenordet är offentligt, och skriptet
vägrar köra med `ENVIRONMENT=production`.
