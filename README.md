# Fältkoll (platform.v2)

Version 2 av AI Platform, byggd på en kopia av [Inooferno/ai-platform](https://github.com/Inooferno/ai-platform) (commit `cebc074`). Originalet ändras inte härifrån.

Fältkoll är arbetsordern, lagret och fakturaunderlaget för en verkstad med tekniker i fält. Teknikern öppnar jobbet i mobilen, trycker Påbörja, lägger till artiklar med streckkod eller sökning, restid och foton, beskriver arbetet och "Klar" skickar ordern till kontoret, även utan täckning. Kontoret justerar underlaget och exporterar det till Pyramid, som fakturerar. Lagret håller saldo per hylla och servicebil, med batcher, serienummer och inventering. Allt är spårbart till person och tid, och flera företag kan dela installationen med helt separata data.

| Dokument | Innehåll |
|---|---|
| [`docs/demo-guide.md`](docs/demo-guide.md) | Demoföretaget och en genomgång av varje roll, med och utan täckning |
| [`docs/drift.md`](docs/drift.md) | Driftguide: installera, uppdatera, säkerhetskopior, felsökning |
| [`docs/andringar.md`](docs/andringar.md) | Allt som har ändrats sedan originalet, steg för steg |
| [`DEVELOPMENT_ROADMAP.md`](DEVELOPMENT_ROADMAP.md) | Inriktning, vad som återstår och vilka beslut som väntar |
| [`PROJECT_GUIDE.md`](PROJECT_GUIDE.md) | Utvecklarguide: arkitektur, databas, regler och kända begränsningar |

## 1. Projektöversikt

### 1.1 Arbetsordern i fält

- **Mina jobb** (tekniker, startsida i mobilen): det som pågår, dagens jobb, kommande jobb per planerad dag och jobb utan dag, sedan lediga jobb som vem som helst kan ta. Akuta och högprioriterade jobb står först, och ett jobb vars planerade dag har passerat visas i rött.
- **Arbetsordern** visar kundens namn, telefon (ring med ett tryck) och adress (öppnar kartan), maskinkortet (MK-nummer, modell, årsmodell, reg.nr) och maskinens historik: tidigare jobb med utfört arbete, monterade artiklar och foton.
- **Klockan** startar först när teknikern trycker Påbörja. Den kan pausas och fortsättas, också över flera dagar, och varje arbetspass sparas med vem och när. Startar teknikern ett annat jobb pausas det första. "Klar" stoppar klockan och debiterar per påbörjad kvart.
- **Restid, framkörning och milersättning** registreras som egna rader på ordern och följer med till fakturaunderlaget, prissatta enligt företagets priser (restid utan eget pris till orderns timpris). En rad utan pris markeras "pris saknas" och måste prissättas innan ordern faktureras.
- **Foton** (skada, typskylt, färdigt arbete, övrigt) tas med mobilens kamera, sparas utan GPS-position och syns både på ordern och på maskinkortet.
- **Artiklar** läggs till genom att skanna streckkod/QR med kameran (med ficklampa där kameran har en), med en hand- eller Bluetooth-skanner, genom att skriva koden eller söka på namn eller hylla. Ett pip och en vibration bekräftar skanningen. En förpacknings streckkod lägger till hela förpackningen (till exempel 12 st). Artiklar som säljs per liter, meter eller kilo anges med decimaler. Varje artikel prissätts på ordern och dras från teknikerns servicebil (eller från artikelns hylla om teknikern inte har någon bil) utan att något behöver väljas; under "Ta material från" kan en annan plats väljas. Finns inte saldot där i systemet registreras uttaget ändå och platsen flaggas för inventering, så att teknikern aldrig blir stoppad.
- **Batch och serienummer** i fält: batcher tas automatiskt i ordningen först utgående (den som går ut först), utan någon fråga. För artiklar med serienummer väljer teknikern serienumret bland dem i bilen med ett tryck, eller skannar det. En GS1-kod på förpackningen (GTIN med batch, serienummer eller bäst före) fyller i allt direkt.
- **Utfört arbete** skrivs eller dikteras (svenska) och sparas automatiskt. Texten följer med till fakturaunderlaget.
- **Kontoret** (Arbetsordrar): klara att fakturera, pågående och nya jobb. Kontoret skapar arbetsordrar (nummer sätts automatiskt), sätter prioritet och planerad dag, väljer tekniker, ändrar uppdrag och maskin, rättar restid och foton och öppnar en order igen.
- **Faktureringskön**: på en klar order justerar kontoret timmar och orderns timpris, restid, framkörning och mil (antal och pris), en artikels pris på just den ordern och texten till kunden, innan den faktureras. Varje justering sparas i ändringsloggen med värdet före och efter. Underlaget visar summa exklusive moms, moms och att betala, och kan kopieras in i faktureringen. "Markera fakturerad" låser underlaget i databasen: kund, villkor, rader, priser och belopp kan inte ändras i efterhand, och senare prisändringar påverkar det inte. Fältkoll gör underlaget; fakturan görs i affärssystemet.
- **Priser** (fliken Priser): företagets timpris, restid, framkörning, milersättning per km och moms. Ett timpris på ordern går före kundens eget, och kundens går före företagets. Kunden kan också ha rabatt på artiklar och avtalsvillkor.
- **Kunder och maskiner**: läggs upp, ändras och arkiveras i samma vy. En arkiverad kund eller maskin får inga nya order men historiken finns kvar, och den kan återställas.
- **Inleverans direkt till en arbetsorder**: materialet registreras som inlevererat och uttaget på ordern i ett steg.
- **Dokument**: varje arbetsorder har "Servicerapport (PDF)" till kunden (utfört arbete, tid, material med batch och serienummer, resor, foton och plats för underskrift, utan priser). Faktureringskön har "Fakturaunderlag (PDF)" med alla rader, kundens villkor och momsspecifikation; en fakturerad order skriver ut det låsta underlaget.
- **Pyramid** (fliken Pyramid, för kontor och administratör): fakturerade order blir en fil med fakturaunderlag som läses in i Pyramid, och varje order kommer med en gång. Kunder och artiklar läses in från Pyramids filer: först en provkörning som visar vad som blir nytt och ändrat, och med ett enda fel i filen sparas ingenting. Filformatet (CSV med semikolon eller XML, teckenkodning och vilken kolumn som är vilket fält) ställs in i appen. Varje import och export sparas med sin fil under Körningar och syns i ändringsloggen. Kunder har ett kundnummer i Pyramid.
- **Utan täckning**: appen kan installeras på hemskärmen och startar utan nät. Teknikern påbörjar, pausar och avslutar jobb, tar material, skriver text, lägger till resor och tar foton, och lagret räknar inventering, även i en källare. Ändringarna sparas på telefonen med rätt tider och skickas när täckningen kommer tillbaka, och varje ändring görs bara en gång även om den skickas flera gånger. Toppraden visar "Offline" och hur många ändringar som väntar; en ändring som servern inte tar emot kan skickas igen eller tas bort. Skriver två personer arbetstext samtidigt gäller den senaste, och den andra sparas som en tidigare version.
- **Appen**: varje sida har en egen adress (till exempel `/jobb/<id>`, `/lager/inventering`, `/pyramid/korningar`), så att länkar, bokmärken, omladdning och bakåtknappen fungerar. Knappar och fält är minst 48 px höga för att gå att träffa med handskar, kontrasten håller WCAG AA, och appen har ljust och mörkt läge (följer enheten, eller väljs med knappen i toppen).
- Tills företaget har sparat egna priser gäller `WORKSHOP_HOURLY_RATE` (standard 895 kr/h), `WORKSHOP_TRAVEL_RATE`, `WORKSHOP_CALLOUT_FEE`, `WORKSHOP_MILEAGE_RATE` och `WORKSHOP_VAT_PERCENT` (standard 25). Verkstadens tidszon, som avgör när en batch är utgången: `WORKSHOP_TIMEZONE` (standard Europe/Stockholm).

### 1.2 Workshop: lagerhantering och spårbarhet

- **Arbetsordrar** med ordernummer som är unika per tenant och status Ny, Pågår, Pausad, Klar att fakturera och Fakturerad.
- **Lagerplatser:** lager › zon › hylla › fack, och varje servicebil som en egen plats kopplad till en tekniker. En plats kan arkiveras när den är tom; historiken finns kvar.
- **Lagerbok:** saldo per artikel och plats, och en rad per rörelse (ingående saldo, inleverans, uttag, retur, flytt in och ut, inventering, ändrad spårning) med batch eller serienummer när artikeln har det. Raderna ändras eller tas aldrig bort och visar vem, när och saldot efteråt.
- **Batch, serienummer och bäst före** (valfritt per artikel): varje inleverans anger batch eller serienummer och vid behov bäst före-datum, och lagret hålls per batch och plats. Uttag och flytt tar först utgående batch automatiskt och hoppar över utgångna. Utgångna och snart utgångna batcher (30 dagar) syns i översikten. Inventering görs per batch. En artikel kan börja eller sluta spåras när som helst; befintligt saldo delas då upp per batch. Allt syns i lagerboken och ändringar i spårning och datum hamnar i ändringsloggen.
- **Flytt** mellan platser, till exempel när bilen fylls på från huvudlagret. Samma idempotensnyckel som vid inleverans gör att en flytt aldrig registreras två gånger.
- **Artiklar** med saldo per plats. Ett saldo får bli negativt på en plats när mer togs ut än systemet visade; platsen flaggas då för inventering. Artikelkortet har:
  - enhet (till exempel st, par, sats, förp, l, m eller kg) och valet hela enheter eller decimaler, så att olja kan tas ut som 2,5 l men en filter bara i hela styck;
  - flera streckkoder per artikel (EAN-13, EAN-8, UPC-A, Code 128 med flera), där en förpacknings kod kan stå för flera enheter; kontrollsiffran i EAN och UPC kontrolleras;
  - inköpspris, försäljningspris och miniminivå, med "under miniminivå" i översikten;
  - en produktbild som sparas på servern (omkodad till WebP utan EXIF-data);
  - artikelns plats (hylla), saldot per plats och artikelns lagerhistorik;
  - artikelnummer, alias och streckkoder delar en och samma nummerserie per företag, så att en skanning aldrig kan peka på två artiklar.
- **Artikelnummer och historik:**
  - varje artikel har ett aktivt primärnummer och kan ha alias;
  - primärnumret kan bytas, och det gamla numret kan behållas som alias;
  - alias kan pensioneras; historiken sparas med vem som ändrade och när;
  - pensionerade nummer visas som historik vid sökning men kan inte väljas.
- **Inleverans:** inkommande material registreras till en plats (artikelns hylla om inget annat väljs) med artikel, antal, valfri referens (till exempel följesedel eller inköpsordernummer), användare och tidpunkt. Saldot ökar direkt. En idempotensnyckel gör att samma inleverans aldrig registreras två gånger, även om begäran skickas om efter ett nätverksfel.
- **Materialuttag** som alltid knyts till artikel, arbetsorder, plats, användare och tidpunkt. Saldot på platsen minskas atomiskt. Visade systemet för lite sparas det som saknades (`shortfall`), saldot blir negativt och platsen flaggas för inventering. Material som inte gick åt lämnas tillbaka som en retur, till bilen om teknikern har en.
- **Inventering** (fliken Inventering):
  - helinventering av en zon, ett lager eller allt, rullande inventering av de artiklar som räknades för längst sedan, eller bara flaggade platser (negativt saldo, brist vid uttag); valfritt blind, så att den som räknar inte ser systemets saldo;
  - flera personer räknar samtidigt, plats för plats med − och +, och varje inmatning sparas med vem, var och när och summeras;
  - artiklar som hittas på fel plats läggs till direkt, och okänt gods registreras med beskrivning och kopplas till en artikel eller avfärdas före godkännandet;
  - granskningen visar förväntat, räknat, differens och värdet av differensen till inköpspris, med orsakskod (skadad, utgången, svinn, felplacerad, felregistrering, hittad, annat) och kommentar per rad;
  - valda rader kan skickas tillbaka för omräkning;
  - godkännandet låser inventeringen och justerar saldot i lagerboken i en transaktion, och den som räknat får inte godkänna; uttag och inleveranser under pågående inventering räknas inte bort;
  - inventeringsrapporten laddas ned som CSV eller Excel med alla rader, differenser, värden, orsaker och okänt gods; under en blind inventering visar den inte systemets saldo för den som räknar.
- **Lagervärdeslista** (Lager › Översikt): saldo per plats och per artikel, värderat till dagens inköps- och försäljningspris, som CSV eller Excel. CSV-filerna är gjorda för Excel på svenska (semikolon och decimalkomma).
- **Lageravstämning** (en enstaka räkning av en plats):
  - det räknade antalet registreras för en plats tillsammans med platsens förväntade saldo och vem som räknade;
  - en administratör godkänner eller avslår efter en bekräftelse som visar nytt saldo och differens; den som räknade kan inte godkänna sin egen räkning;
  - ett godkännande justerar saldot spårbart, och granskare och tidpunkt sparas;
  - godkännande spärras om saldot på platsen har ändrats sedan räkningen.
- **Spårbarhet:** varje inleverans, uttag, nummerändring, räkning, inventering och granskning visar vem som gjorde den och när. Alla roller ser e-postadressen, och den inloggade användaren visas som "Du".
- **Behörigheter per roll** (kontrolleras i backend för varje anrop, menyn visar bara det rollen får använda):
  - läsare (viewer) ser allt men ändrar inget;
  - tekniker (technician) tar jobb, kör klockan, registrerar uttag och returer och skriver arbetstext;
  - lagermedarbetare (warehouse) tar emot gods, sköter artiklar och nummer, räknar lagret och kan ta uttag till en arbetsorder, men godkänner inte räkningar;
  - kontor (office) skapar och planerar arbetsordrar, sköter kunder och maskinkort, tar emot gods, justerar och fakturerar;
  - administratör (customer admin) kan allt ovan, godkänner räkningar och hanterar användarna i den egna kundmiljön;
  - plattformsadministratör (platform admin) skapar kundmiljöer och har ingen åtkomst till verkstadsdata.

En guide för att demonstrera och testa Fältkoll finns i [`docs/demo-guide.md`](docs/demo-guide.md). Vad som återstår står i [`DEVELOPMENT_ROADMAP.md`](DEVELOPMENT_ROADMAP.md).

### 1.3 Plattform och AI

- Inloggning med kortlivad åtkomsttoken (15 minuter) och en roterande förnyelsetoken i en httpOnly-cookie, så att man förblir inloggad i 30 dagar utan att token ligger i webbläsarens lagring. Upprepade felaktiga inloggningar pausas per e-postadress och per IP-adress. Lösenord är minst 12 tecken. Byte av eget lösenord, ett nytt lösenord från administratören och en avaktivering loggar ut användaren överallt.
- Ändringslogg: vem som skapat och ändrat användare, roller och lösenord, ändrat priser och timmar, fakturerat och godkänt räkningar, och när. Loggen sparas i samma transaktion som ändringen och kan inte ändras i efterhand. Administratörer ser den under "Ändringslogg".
- Hälsokontroller (`/health` och `/health/ready`), strukturerad loggning med request-id och säkerhetshuvuden på alla svar. I produktion vägrar servern starta om hemligheter, cookie-inställningar eller CORS inte är satta.
- Strikt separering av data mellan företag (multi-tenancy).
- Verksamhetsassistent (menyn "AI-assistent", `backend/app/services/assistant/`): "Dagens prioriteringar" per roll (kontor, lager, tekniker) och svar på frågor om arbetsordrar, fakturering, lager, servicebilar, maskinhistorik och manualer. Alla siffror räknas fram i Python av skrivskyddade verktyg som ärver användarens företag och roll. Språkmodellen formulerar bara svaret, och varje svar har klickbara källor. En tekniker får aldrig fakturabelopp eller priser. Prioriteringarna fungerar utan AI.
- Åtgärdsförslag med manuellt godkännande: be assistenten t.ex. "Skapa kontrollinventering för negativa saldon" (lager och admin), "Skapa arbetsorder för MK-1042: …" (kontor och admin) eller "Skriv servicerapport för order 1005: …" (tekniker på eget jobb, kontor och admin). Assistenten sparar bara ett förslag (`pending`, tabellen `assistant_proposals`) med exakt förhandsgranskning. Inget annat ändras förrän användaren trycker "Godkänn och utför". Då kontrolleras företag, användare, roll, giltighet och status igen, den vanliga tjänsten körs och åtgärden loggas i ändringsloggen, och samma förslag kan bara utföras en gång. "Avbryt" stänger förslaget.
- Assistenten finns som egen sida och, på datorn, som hopfällbar sidopanel (knappen med gnistor i toppraden, med antal viktiga punkter). På mobilen öppnar knappen assistentsidan, så panelen aldrig skymmer teknikerns jobb.
- Val av språkmodell i `.env`: `AI_PROVIDER=ollama` (lokal), `openai` (valfritt OpenAI-kompatibelt API, t.ex. EU-hostat, med `OPENAI_BASE_URL`, `OPENAI_API_KEY` och `OPENAI_MODEL`) eller `none` (regelbaserat, utan modell). Om modellen inte svarar inom `AI_TIMEOUT_SECONDS` visas nyckeltalen och länkarna med ett lugnt meddelande.
- Dokumentsökning (RAG) över uppladdade PDF-dokument.
- Kunskapsbas: PDF-dokument kan laddas upp, listas och indexeras om, inom den egna tenanten. Det kräver behörigheten att hantera kunskapsbasen.

AI är ett stöd för att tolka data som redan är tillförlitligt registrerad. AI kan inte veta att en artikel har tagits om uttaget aldrig registrerats.

## 2. Teknikstack

- **Backend:** Python, FastAPI, SQLAlchemy 2, Pydantic 2, PostgreSQL 17, Alembic, Pytest, JWT-autentisering
- **Frontend:** React 19, TypeScript, Vite, React Router, oxlint, `node --test`; installerbar webbapp (PWA) med service worker och IndexedDB för offline
- **AI:** Ollama med Llama 3.1 8B och nomic-embed-text, Retrieval-Augmented Generation (RAG)
- **Drift:** Docker Compose, Caddy (automatisk HTTPS), PostgreSQL 17, dagliga säkerhetskopior
- **CI:** GitHub Actions (`.github/workflows/ci.yml`): backend, frontend, end-to-end med Playwright och hela Docker-stacken

## 3. Projektstruktur

```text
.
├── .github/workflows/ci.yml   CI: backend, frontend, end-to-end och Docker-stacken
├── backend/
│   ├── app/
│   │   ├── core/              inställningar, loggning, idempotensnycklar
│   │   ├── security/          JWT, lösenord, roller och behörigheter
│   │   ├── tenants/           tenants
│   │   ├── conversations/     konversationer och meddelanden
│   │   ├── services/          Ollama, AI-router, kunskapsbas (RAG)
│   │   ├── workshop/          verkstaden: en service och en router per område
│   │   ├── all_models.py      alla databasmodeller
│   │   └── main.py            appen och routrarna
│   ├── migrations/            Alembic
│   ├── tests/                 pytest
│   ├── create_demo_data.py    demoföretag för utveckling
│   ├── ruff.toml              lintregler (`ruff check .`)
│   ├── requirements.txt       paket som servern behöver
│   └── requirements-dev.txt   plus test- och lintverktyg
├── frontend/
│   ├── src/                   React-appen: app/ (inloggning, meny, adresser), api/,
│   │                          design/ (designsystem), field/, office/, warehouse/,
│   │                          offline/ (telefonens lagring och synk), admin/, ai/ och shared/
│   ├── build/serviceWorker.ts service workern som gör att appen startar utan nät
│   ├── tests/                 logiktester (node --test)
│   ├── e2e/                   end-to-end-tester (Playwright)
│   └── package.json
├── deploy/                    Caddyfile, webbavbildningen, säkerhetskopior, röktest
├── docker-compose.yml         produktionsstacken (inställningar i .env, mall .env.example)
├── docs/
│   ├── demo-guide.md          demo- och testguide
│   ├── drift.md               driftguide
│   └── andringar.md           sammanställning av alla ändringar
├── DEVELOPMENT_ROADMAP.md
├── PROJECT_GUIDE.md
└── README.md
```

## 4. Kom igång

Detaljerade instruktioner finns i `PROJECT_GUIDE.md`, avsnitt 5.

Krav: Python 3.13, PostgreSQL 17 och Node.js 22. Ollama behövs bara för AI-funktionerna.

### Backend

```sh
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
```

1. Konfiguration: `backend/.env` är valfri lokalt. `backend/app/core/config.py` har standardvärden för utveckling:
   - `DATABASE_URL` pekar på `ai_platform` på localhost;
   - `TEST_DATABASE_URL` pekar på `ai_platform_test` på localhost;
   - `JWT_SECRET_KEY` är en nyckel som bara är avsedd för utveckling.

   Skapa `backend/.env` om du behöver andra värden. Filen committas aldrig. **Standardvärdena är inte lämpliga för produktion.** Med `ENVIRONMENT=production` vägrar servern starta tills `JWT_SECRET_KEY`, `DATABASE_URL`, `COOKIE_SECURE=true`, `CORS_ORIGINS` (https) och `API_DOCS=false` är satta. Alla inställningar beskrivs i `PROJECT_GUIDE.md`, avsnitt 2.
2. Skapa separata databaser för utveckling och test, till exempel `ai_platform` och `ai_platform_test`.
3. Ny, tom databas. Kontrollera först `DATABASE_URL`:

   ```sh
   alembic upgrade head
   ```

   Hela databasen byggs av migrationerna.

   Befintlig databas: ta en backup och kör sedan bara `alembic upgrade head`.
4. Starta servern:

   ```sh
   uvicorn app.main:app --reload
   ```

### Frontend

```sh
cd frontend
npm ci
npm run dev
```

### Testa själv med demodata

Efter `alembic upgrade head` i en utvecklingsdatabas:

```sh
cd backend
python create_demo_data.py
```

Det skapar företaget "Demoverkstad" med påhittade kunder (en med eget timpris och rabatt), maskiner, artiklar med streckkoder, batcher och serienummer, ett huvudlager med zoner och hyllor, en servicebil per tekniker som är påfylld från lagret, företagets priser, fem arbetsordrar med prioritet och planerad dag, ett fakturerat bromsjobb på Scanian (MK-0877) så att maskinkortet har historik, ett oljebyte som väntar i faktureringskön och en inventering av zon B som väntar på godkännande. Lösenord för alla: `Demo1234!`. Hela demon steg för steg står i [`docs/demo-guide.md`](docs/demo-guide.md).

- `patrik@demo.se` och `sara@demo.se`: tekniker. Öppna sidan i mobilen (eller smalt fönster) för teknikervyn.
- `kontor@demo.se`: kontoret.
- `lager@demo.se`: lagermedarbetare.
- `admin@demo.se`: administratör för Demoverkstad, godkänner inventeringen under Lager › Inventering.
- `revisor@demo.se`: läsare, ser allt men ändrar inget.

Skriptet vägrar köra om Demoverkstad redan finns, och bara med `ENVIRONMENT=development` (standard).

### Driftsättning

Produktion körs med Docker Compose på en egen server: Caddy med automatisk HTTPS, API, PostgreSQL och dagliga säkerhetskopior. All konfiguration står i `.env` (mall: `.env.example`). Hela proceduren, med första användarna, uppdateringar och återställning, står i [`docs/drift.md`](docs/drift.md).

### Kontroller

Aktivera backendens virtuella miljö innan backendtesterna körs, annars hittas inte `pytest` och beroendena. Kör sedan från projektets rot:

```sh
source backend/.venv/bin/activate
(cd backend && ruff check . && pytest -m "not ollama")
(cd frontend && npm run lint && npm test && npm run build)
```

Backendtesterna tömmer databasen i `TEST_DATABASE_URL`. Därför vägrar de köra om inte båda dessa villkor är uppfyllda:

- databasnamnet i `TEST_DATABASE_URL` slutar på `_test`;
- testdatabasen är en annan databas än den som `DATABASE_URL` pekar på.

End-to-end-testerna kör produktionsbygget mot backend och en ny demodatabas i Chromium (se [`frontend/e2e/README.md`](frontend/e2e/README.md)):

```sh
createdb faltkoll_e2e
(cd frontend && E2E_DATABASE_URL=postgresql+psycopg://<användare>:<lösenord>@localhost:5432/faltkoll_e2e npm run e2e)
```
