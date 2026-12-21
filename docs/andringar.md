# Vad som har ändrats i Fältkoll (platform.v2)

En sammanställning av allt som har gjorts sedan kopian av
[Inooferno/ai-platform](https://github.com/Inooferno/ai-platform) (commit
`cebc074`), till och med produktionsplanens sista steg. Detaljerna står i
varje pull request och i [`PROJECT_GUIDE.md`](../PROJECT_GUIDE.md).

## Kort

- **Från lagerverktyg till fältservice.** Originalet höll reda på lager,
  uttag och avstämningar. Fältkoll är nu hela flödet för en verkstad med
  servicebilar: teknikerns jobb i mobilen med klocka, artiklar, resor,
  foton och text, kontorets fakturaunderlag och export till Pyramid, och
  ett lager med platser, servicebilar, batcher, serienummer och
  inventering.
- **Driftsäkert.** Databasen byggs bara av migrationer som går att backa,
  inloggningen förnyas säkert, sex roller styr vad var och en får göra,
  och allt körs med Docker Compose, automatisk HTTPS och dagliga
  säkerhetskopior som provas i CI.
- **Fungerar utan täckning.** Appen startar utan nät, sparar ändringarna på
  telefonen och skickar dem en gång när nätet kommer tillbaka.
- **Testat.** 208 backendtester i originalet; nu 1 087 backendtester, 339
  frontendtester och 6 end-to-end-tester i en riktig webbläsare, alla i CI
  på varje ändring.

## Steg för steg

| PR | Steg | Vad |
|---|---|---|
| [#1](https://github.com/ali198ap198-ops/platform.v2/pull/1) | Teknikerflöde | Mina jobb i mobilen, arbetsorder med kund, maskinkort och historik, klocka per kvart, kontorets fakturering, kunder och maskiner. |
| [#2](https://github.com/ali198ap198-ops/platform.v2/pull/2) | 1. Backend | En router och en service per område i stället för en stor fil. |
| [#3](https://github.com/ali198ap198-ops/platform.v2/pull/3) | 2. Migrationer | Hela databasen byggs av Alembic; CI kör upgrade, downgrade till grunden och upgrade igen, och `alembic check`. |
| [#4](https://github.com/ali198ap198-ops/platform.v2/pull/4) | 3. Säkerhet | Åtkomsttoken på 15 minuter och roterande förnyelsetoken i httpOnly-cookie, spärr efter felaktiga inloggningar, roller för lager och kontor, hälsokontroller, säkerhetshuvuden, produktion vägrar starta med osäkra inställningar. |
| [#5](https://github.com/ali198ap198-ops/platform.v2/pull/5) | 3. Drift | Docker Compose med Caddy (automatisk HTTPS), migrering före start, dagliga säkerhetskopior med återställning, serverkommandon för kundmiljöer, driftguide. |
| [#6](https://github.com/ali198ap198-ops/platform.v2/pull/6) | 3. Ändringslogg | Vem som ändrat användare, roller, lösenord, priser och godkännanden, i samma transaktion som ändringen och utan möjlighet att ändra i efterhand. |
| [#7](https://github.com/ali198ap198-ops/platform.v2/pull/7) | 4a. Artikelregister | Enheter och decimaler, flera streckkoder och förpackningskoder, inköps- och försäljningspris, miniminivå, produktbild. |
| [#8](https://github.com/ali198ap198-ops/platform.v2/pull/8) | Lint | Inga lintvarningar, och lint stoppar på varningar. |
| [#9](https://github.com/ali198ap198-ops/platform.v2/pull/9) | 4b. Lagerplatser | Lager, zoner, hyllor och servicebilar, saldo per plats, flytt, lagerbok där inget skrivs över, negativt saldo tillåtet och flaggat. |
| [#10](https://github.com/ali198ap198-ops/platform.v2/pull/10) | 4c. Batcher | Batch, serienummer och bäst före, först utgående, GS1-koder. |
| [#11](https://github.com/ali198ap198-ops/platform.v2/pull/11) | 5. Inventering | Hel, rullande och flaggad inventering, blind räkning, flera som räknar samtidigt, okänt gods, granskning med orsak och värde, godkännande av någon som inte räknat. |
| [#12](https://github.com/ali198ap198-ops/platform.v2/pull/12) | 6. Fältservice | Arbetspass med vem och när, restid, framkörning och mil, foton, maskinhistorik, prioritet och planerad dag. |
| [#13](https://github.com/ali198ap198-ops/platform.v2/pull/13) | 7a. Fakturering | Företagets och kundens priser, kundvillkor och rabatt, faktureringskö där varje justering loggas, låst fakturaunderlag. |
| [#14](https://github.com/ali198ap198-ops/platform.v2/pull/14) | 7b. Dokument | Servicerapport och fakturaunderlag som PDF, lagervärde och inventeringsrapport som CSV och Excel. |
| [#15](https://github.com/ali198ap198-ops/platform.v2/pull/15) | 8. Pyramid | Filadapter (CSV med semikolon eller XML, inställbara kolumner och teckenkodning), import av kunder och artiklar med provkörning, export av fakturaunderlag, körlogg. |
| [#16](https://github.com/ali198ap198-ops/platform.v2/pull/16) | 9. Frontend | Egen adress för varje sida, gemensam API-klient med cache, designsystem med ljust och mörkt läge och 48 px knappar för handskar. |
| [#17](https://github.com/ali198ap198-ops/platform.v2/pull/17) | 10. Offline | Installerbar app som startar utan nät, kö för ändringar på telefonen, idempotensnyckel på alla skrivande anrop, krockhantering utan dataförlust. |
| Denna | 11. Produktion | End-to-end-tester i CI, README, driftguide, demoguide, roadmap och den här sammanställningen. |

## Efter planen

| PR | Vad |
|---|---|
| [#30](https://github.com/ali198ap198-ops/platform.v2/pull/30) | Småfixar från användartestet: utgångna partier skiljs från de som snart går ut, "Ny artikel"-knapp, rapporter i inventeringen. |
| [#31](https://github.com/ali198ap198-ops/platform.v2/pull/31) | Spårning: sök på batch- och serienummer, se var ett parti kom ifrån och vilka jobb, kunder och maskiner det gick till. |
| [#32](https://github.com/ali198ap198-ops/platform.v2/pull/32) | Inköp: leverantörer, beställningsförslag (under min, det som är på väg räknas med, fyll upp till max), inköpsorder som utkast, beställd, mottagen eller makulerad, beställningen som mejl eller text, inleverans per följesedel mot ordern. |
| [#33](https://github.com/ali198ap198-ops/platform.v2/pull/33) | Inventering: skanna hyllans etikett och artiklarna när man räknar, även med kameran. |
| [#34](https://github.com/ali198ap198-ops/platform.v2/pull/34) | Etiketter (artiklar och hyllor, PDF) och rapporter: lagerhändelser för en period och artiklar utan uttag. |
| [#35](https://github.com/ali198ap198-ops/platform.v2/pull/35) | Fyll på bilar (min/max per servicebil, fyll på med ett klick), planerat material på jobben och plocklista per dag, kassera via avstämning. |
| [#36](https://github.com/ali198ap198-ops/platform.v2/pull/36) | Inloggning: visa lösenord, "Glömt lösenordet?", länk till Kom igång; formulär från webbplatsen sparas på servern och syns för plattformsadministratören. |
| [#37](https://github.com/ali198ap198-ops/platform.v2/pull/37) | "Skicka feedback" heter nu "Rapportera ett problem", och administratörens sida "Rapporterade problem". |
| [#40](https://github.com/ali198ap198-ops/platform.v2/pull/40) | Fakturaunderlaget delas in i kategorier: Arbete, Resor och Material, med delsumma för Resor och Material. Samma indelning i PDF:en och i "Kopiera underlag". |
| [#42](https://github.com/ali198ap198-ops/platform.v2/pull/42) | Fakturaunderlagen säger vem, när och vad: kundnummer, beställning, arbetsdatum och tekniker i PDF:en, i "Kopiera underlag" och hos kontoret; Pyramid-filen får också adress, villkor, momssats, registreringsnummer och radtyp (Arbete, Resor, Material) som standard, och text på flera rader blir en rad i CSV. Nya fält går att välja i Pyramid-inställningarna. |
| [#53](https://github.com/ali198ap198-ops/platform.v2/pull/53) | Design: exempeltext i tomma fält ser inte längre ifylld ut; kontorets och lagrets flikar ligger på en rad i mobilen. |
| [#54](https://github.com/ali198ap198-ops/platform.v2/pull/54) | Kundlista: tryck på en kund och se kontaktuppgifter, maskinerna den äger och alla dess arbetsordrar (`/kunder/<id>`). |
| [#55](https://github.com/ali198ap198-ops/platform.v2/pull/55) | Företaget (`/foretaget`, ersätter Priser): logga, företagsuppgifter och priser på en sida med en Spara-knapp. Loggan står överst på servicerapporter och fakturaunderlag. |
| [#56](https://github.com/ali198ap198-ops/platform.v2/pull/56) | E-post från appen: "Skicka med e-post" på en order skickar servicerapporten eller fakturaunderlaget till kunden och arbetsordern (ny PDF) till teknikern; en dags arbetsordrar till varje tekniker i ett mejl. SMTP i `.env`; utan server bara i loggen (utveckling) eller avstängt (produktion). |
| [#57](https://github.com/ali198ap198-ops/platform.v2/pull/57) | Lägg upp lagret (`/lagg-upp`): läs in artiklar med saldo och beställningspunkt, kunder och maskiner från Excel (.xlsx) eller CSV i vilket vanligt format som helst. Appen föreslår kolumnerna från rubrikerna (Winbas, Pyramid, egna), kontrollerar hela filen och sparar allt eller inget. Startsaldo bara för nya artiklar; maskiner kopplas till ägaren på kundnummer eller namn och en ny ägare blir kund. "Läs in från fil" på Kunder, Maskiner och Artiklar. Ingen migrering. |
| [#58](https://github.com/ali198ap198-ops/platform.v2/pull/58) | Schema (`/schema`, flik under Arbetsordrar): teknikernas vecka med en rad per tekniker och en kolumn per dag. Dra ett jobb till en tekniker och dag, eller tryck på jobbet och välj; "Att planera" visar jobb utan dag och försenade. Kuvertet vid en dag mejlar dagens arbetsordrar till varje tekniker. Helgen visas på begäran; på lördag och söndag öppnar nästa vecka. Bara frontend. |
| [#59](https://github.com/ali198ap198-ops/platform.v2/pull/59) | Företagets logga syns i menyn under Fältkoll för alla i verkstaden, och byts direkt när en ny sparas under Företaget. Bara frontend. |
| [#60](https://github.com/ali198ap198-ops/platform.v2/pull/60) | "Skicka med e-post": välj själv vem mejlet går till. Under Till finns knappar för kunden, Mig själv och varje tekniker (tryck för att lägga till eller ta bort), och vilken adress som helst kan skrivas in, flera med komma. Bara frontend. |
| [#61](https://github.com/ali198ap198-ops/platform.v2/pull/61) | Lägg upp lagret känner igen exporter från Winbas och Pyramid utan att något väljs: deras egna kolumnnamn (Winbas: Nummer, Lagersaldo, Pris 1, Beställningspunkt; Pyramid: Artikelkod, Saldo, Kalkylpris, Pris exkl, Kundkod), rubrikraden hittas även under en titel, kolumner utan bra rubrik gissas från innehållet (e-post, org.nr, telefon, postnummer, "123 45 Ort", reg.nr, årsmodell, enhet). Visar "Filen känns igen som en export från …" och "Gissad utifrån innehållet". Ingen migration. |
| [#63](https://github.com/ali198ap198-ops/platform.v2/pull/63) | Ny roll **Verkmästare** (`workshop_manager`): leder kontoret, lagret och teknikerna, godkänner inventeringar och lägger till användare i sitt eget företag (kontor, lager, tekniker, läsare), men ser inte ändringsloggen eller rapporterade problem. Nya behörigheter `view_audit_log` och `manage_feedback` (bara administratören). Administratören kan göra någon till verkmästare. Migration `f1b7c3e9a2d4` (ck_users_role). |

## Databasen

Migrationerna i ordning från originalet (alla med förkontroll och en
downgrade som är provad i CI; vad en downgrade raderar står i
`PROJECT_GUIDE.md`, avsnitt 4):

| Migration | Vad |
|---|---|
| `e4b7c2a9d1f6` | Teknikerns arbetsorder, kunder och maskiner |
| `1c6e0b7d4a52` | Dubbel främmande nyckel borttagen |
| `2d7a9c41e8b3` | Förnyelsetoken och inloggningsförsök |
| `6b3e0f2c9a71` | Ändringslogg och rollkontroll |
| `8c1d5a7e3f20` | Artikelregister, streckkoder, decimaler |
| `a3c9e5f17b42` | Lagerplatser, saldo per plats, flytt, lagerbok |
| `b6f1d3a8c2e9` | Batch, serienummer, bäst före |
| `d4e8a2c6f1b3` | Inventering |
| `e5c3a9d7b1f4` | Fältservice: arbetspass, resor, foton, planering |
| `f2b8d4c6a1e3` | Priser, kundvillkor, arkivering, låsta underlag |
| `a6d1f3b8c2e9` | Pyramid: kundnummer, inställningar, körningar |
| `c7e2a9f4b1d8` | Offline: idempotensnycklar, textversioner |
| `d3f8b1a6e4c2` | Feedback till utvecklaren |
| `e9a4c1f7b2d5` | Assistentens förslag |
| `dda550f4fb15` | Inköp: leverantörer, inköpsorder, maxnivå och leverantör per artikel |
| `a43507b2f531` | Nivåer per servicebil och planerat material på jobb |
| `558f30400d5f` | Förfrågningar från webbplatsen |
| `a8f2c6e1d9b4` | Företagets logga (downgrade raderar loggan) |

## Beslut som Ali har tagit

- Ingen frysning inför demon; onsdagen är en presentation.
- Negativt saldo per lagerplats är tillåtet och flaggas för inventering.
- Fältkoll gör bara fakturaunderlaget; Pyramid fakturerar.
- Pyramid kopplas med en utbytbar adapter: filer (CSV med semikolon och
  XML) nu, fältmappning när formatet är känt.
- Drift med Docker Compose och Caddy hos valfri svensk eller EU-baserad
  leverantör, all konfiguration i `.env`.
- Administratören ser och får göra allt i företaget: kontorets
  arbetsordrar, lagret, Pyramid, användarna och även teknikerns "Mina
  jobb".
- Verkmästaren leder verkstaden och lägger till användare i sitt företag,
  men ändringsloggen och de rapporterade problemen är bara administratörens.
- Domänen är `havra.se`, registrerad hos Strato; appen ligger på
  `app.havra.se`.
- Servern är en VPS hos GleSYS i Sverige, till en början utan lokal AI.

## Det som återstår

Beslut och uppgifter som behövs innan första kunden, och det som byggs
därefter, står i [`DEVELOPMENT_ROADMAP.md`](../DEVELOPMENT_ROADMAP.md).
