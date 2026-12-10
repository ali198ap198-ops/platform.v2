# Fältkoll – roadmap

Vart produkten är på väg, vad som är klart och vad som återstår. Hur koden
är byggd och reglerna för att ändra den står i
[`PROJECT_GUIDE.md`](PROJECT_GUIDE.md); allt som har ändrats sedan
originalet står i [`docs/andringar.md`](docs/andringar.md).

## 1. Inriktning

Fältkoll är arbetsordern, lagret och fakturaunderlaget för en verkstad med
tekniker i fält.

- **Inget extra steg.** Teknikern ska inte göra mer än i dag: öppna jobbet,
  Påbörja, skanna det som går åt, skriv vad som är gjort, Klar.
- **Lagret går att lita på.** Varje uttag är knutet till artikel, plats,
  arbetsorder, användare och tid, och lagerboken skrivs aldrig över.
  Avvikelser hittas vid inventering och rättas spårbart.
- **Affärssystemet fakturerar.** Fältkoll gör underlaget; Pyramid (eller ett
  annat affärssystem genom en ny adapter) gör fakturan och bokföringen.
- **Fungerar i källaren.** Allt teknikern och lagret gör fungerar utan
  täckning och kommer fram en gång.
- **AI är ett stöd**, som tolkar data som redan är rätt registrerad. Den är
  inte produkten.

## 2. Klart

Produktionsplanens elva steg är klara och mergade (se
`docs/andringar.md`): teknikerflödet, fältservice, kontor och fakturering
med PDF och export, Pyramid som filer, lager med platser, servicebilar,
batcher och inventering, säker inloggning och roller, ändringslogg, drift
med Docker Compose, HTTPS och säkerhetskopior, en ny frontend och offline.
Allt provas i CI med backend-, frontend- och end-to-end-tester och en
riktig Docker-stack.

## 3. Innan första kunden

Beslut och uppgifter som väntar på Ali:

- [ ] **Server.** Vald: en VPS hos GleSYS i Sverige, 2 kärnor, 4 GB
  minne och minst 40 GB disk (utan lokal AI). Återstår att beställa den.
  Domänen är klar: `havra.se` hos Strato, och appen ska ligga på
  `app.havra.se`. När servern finns: peka A-posten på den
  (`docs/drift.md`, avsnitt 2) och följ sedan avsnitt 3.
- [ ] **Säkerhetskopior på en annan plats.** Kopiorna ligger i dag på samma
  server. Välj en plats hos en annan leverantör än GleSYS (till exempel
  Hetzner i Finland eller Tyskland) eller i ett annat
  datacenter inom EU, så läggs kopieringen in.
- [ ] **Foton och filer.** I dag en Docker-volym på servern som ingår i
  säkerhetskopian. Räcker det, eller ska de ligga i objektlagring?
- [ ] **Pyramids format.** Exempelfiler eller dokumentation för import av
  kunder och artiklar och för fakturaunderlaget. Kolumnerna ställs in i
  appen, utan ny kod, när formatet är känt.
- [ ] **Pilotkunden.** Vilka användare, vilka artiklar och vilket saldo som
  läses in från start.

## 4. Nästa

I ungefärlig ordning efter nytta. Var och en blir en egen gren och PR med
tester, och de som ändrar schemat får förkontroll och downgrade.

- [ ] **Pyramid via API** när det finns inloggningsuppgifter: samma adapter,
  utan att kontoret flyttar filer.
- [ ] **Rätta en inleverans eller ett uttag** med en motpost som pekar på
  originalet, i stället för en avstämning (behöver ett produktbeslut: ska
  rättelser granskas?).
- [ ] **Sökning på servern** i stället för hela artikellistan i
  webbläsaren, för lager med tiotusentals artiklar.
- [ ] **Leverantörer och inköpsorder**, när beställt mot levererat behöver
  jämföras.
- [ ] **AI över verkstadens data**, till exempel återkommande avvikelser per
  artikel och plats, bearbetat lokalt.
- [ ] **Komponenttester** för de största vyerna (i dag testas logiken, och
  flödena end-to-end).

