# Demo- och testguide: Workshop

Guiden visar hur man förbereder en demomiljö och demonstrerar Workshop-modulen
steg för steg: artikelregister, inleverans, uttag, inventeringsavstämning och
spårbarhet. Varje steg har ett förväntat resultat. Texterna inom citattecken
är exakt det som visas i gränssnittet.

Guiden beskriver bara funktioner som finns i koden. Tekniska detaljer finns i
[`PROJECT_GUIDE.md`](../PROJECT_GUIDE.md), avsnitt 3.

> **Använd aldrig riktiga lösenord, riktiga kunduppgifter eller en databas
> med riktiga data i en demo.** Alla namn, e-postadresser och artiklar nedan
> är påhittade. Välj egna engångslösenord.

## 1. Förberedelser

### 1.1 Krav

- Python 3.13, PostgreSQL 17 och Node.js 22.
- Ollama behövs inte för Workshop-demon.

### 1.2 Egen demodatabas

Skapa en separat databas som bara används för demon, till exempel
`workshop_demo`. Använd inte utvecklings-, test- eller produktionsdatabasen.

```sh
createdb workshop_demo
```

### 1.3 Starta backend mot demodatabasen

Från `backend/`, med den virtuella miljön aktiverad (se `PROJECT_GUIDE.md`,
avsnitt 5.2). Kontrollera att `DATABASE_URL` pekar på demodatabasen innan
något körs:

```sh
export DATABASE_URL=postgresql+psycopg://localhost/workshop_demo
alembic upgrade head
```

### 1.4 Skapa kundmiljö och demoanvändare

Det finns inget gränssnitt för att skapa en kundmiljö (tenant) eller den
första administratören. Spara därför skriptet nedan **utanför repot**, till
exempel som `~/skapa_demomiljo.py`. Det skapar kundmiljön "Demoverkstad" och
tre användare, en per roll, och frågar efter lösenorden när det körs.
Lösenorden hamnar alltså varken i filen eller i terminalhistoriken.

```python
import getpass

from app.database import SessionLocal
from app.security.permissions import UserRole
from app.security.user_service import user_service
from app.tenants.db_models import TenantDB

USERS = [
    ("admin@example.com", UserRole.CUSTOMER_ADMIN),
    ("tekniker@example.com", UserRole.TECHNICIAN),
    ("lasare@example.com", UserRole.VIEWER),
]

with SessionLocal() as db:
    tenant = TenantDB(name="Demoverkstad", slug="demoverkstad")
    db.add(tenant)
    db.commit()
    db.refresh(tenant)

    for email, role in USERS:
        password = getpass.getpass(f"Lösenord för {email} (minst 12 tecken): ")
        if len(password) < 12:
            raise SystemExit("Lösenordet måste ha minst 12 tecken.")
        user_service.create_user(
            db=db, email=email, password=password, role=role, tenant_id=tenant.id,
        )
        print(f"Skapade {email} ({role.value})")

    print(f"Kundmiljö: {tenant.name} ({tenant.id})")
```

Kör det från `backend/`, med samma `DATABASE_URL` som i 1.3:

```sh
PYTHONPATH=. python ~/skapa_demomiljo.py
```

**Förväntat:** tre rader "Skapade …", en per användare, och sist
"Kundmiljö: Demoverkstad (…)".

`PYTHONPATH=.` behövs eftersom skriptet ligger utanför `backend/`.

### 1.5 Starta servrarna

Backend, från `backend/` med samma `DATABASE_URL`:

```sh
uvicorn app.main:app --port 8000
```

Frontend, från `frontend/`:

```sh
npm ci
npm run dev
```

Öppna `http://localhost:5173`. Backend tillåter bara anrop från den adressen
(CORS), och frontend anropar `http://localhost:8000` om inte `VITE_API_URL`
är satt.

### 1.6 Skärm

Demon fungerar på dator, surfplatta och mobil. På skärmar som är högst
700 px breda är sidomenyn stängd från början. Öppna den med ☰ uppe till
vänster. Den stängs när du väljer en sida eller klickar utanför den. Breda
tabeller kan scrollas i sidled på smala skärmar.

## 2. Roller i demon

| Användare | Roll | Kan i Workshop |
|---|---|---|
| `admin@example.com` | Kundadministratör (`customer_admin`) | Allt: arbetsordrar, artiklar och nummer, inleveranser, uttag, avstämningar och granskning |
| `tekniker@example.com` | Tekniker (`technician`) | Se allt, ta jobb och registrera uttag och returer |
| `lasare@example.com` | Läsare (`viewer`) | Se allt, men inte ändra något |

Det finns också rollerna kontor (`office`: arbetsordrar, kunder, maskinkort,
inleverans och fakturering) och lagermedarbetare (`warehouse`: artiklar,
inleverans, räkning och uttag; räkningarna godkänns av administratören). Skapa dem på
samma sätt om du vill visa dem. En plattformsadministratör (`platform_admin`)
har ingen åtkomst till verkstadsdata och behövs inte i demon.

Den inloggade användarens roll visas uppe till höger, bredvid e-postadressen,
till exempel "Tekniker". Alla workshop-roller landar på **Verkstad → Översikt**
efter inloggningen.
Formulär visas bara för roller som får använda dem. Listorna visas för alla.

## 3. Artikelregister (som kundadministratör)

Logga in som `admin@example.com` och gå till fliken **Artiklar**.

| Steg | Gör så här | Förväntat resultat |
|---|---|---|
| 3.1 | Fyll i Artikelnummer `OF-100`, Namn `Oljefilter`, Startsaldo `3` och klicka **Skapa artikel**. | "Artikel OF-100 skapades med saldo 3 st." Artikeln syns i listan "Artiklar och lagersaldo". |
| 3.2 | Skapa `LF-200` `Luftfilter` med Startsaldo `10`. | "Artikel LF-200 skapades med saldo 10 st." |
| 3.3 | Klicka **Hantera nummer** på raden för OF-100. Skriv `OLJ-100` under Aliasnummer och klicka **Lägg till alias**. | "Aliaset OLJ-100 lades till. Artikeln kan nu hittas på numret." |
| 3.4 | Skriv `OF-101` under Nytt primärnummer, låt "Behåll OF-100 som aktivt alias" vara ikryssad och klicka **Byt primärnummer**. | En bekräftelse visas först. Klicka **Bekräfta**: "Primärnumret är nu OF-101. OF-100 behölls som alias." |
| 3.5 | Titta på historiken i panelen. | OF-100 visas som pensionerat primärnummer, och OLJ-100, OF-100 och OF-101 som aktiva. Varje rad har datum och "Ändrad av". |
| 3.6 | Sök på `OLJ-100` eller `OF-100` i sökfältet ovanför listan. | Artikeln OF-101 hittas på både alias och gammalt nummer. |

Skapa också en arbetsorder under fliken **Arbetsordrar**: Arbetsordernummer
`AO-2026-001`, Beskrivning `Service bil 12`, **Skapa arbetsorder**.
**Förväntat:** "Arbetsorder AO-2026-001 skapades." med status "Öppen".

## 4. Inleverans (som kundadministratör)

Fliken **Inleverans**.

| Steg | Gör så här | Förväntat resultat |
|---|---|---|
| 4.1 | Sök `OF-101` och tryck Enter. Ange Antal `10` och Referens `FS-1001`. | Under formuläret: "Registrerat saldo 3 st, efter inleverans 13 st." |
| 4.2 | Klicka **Registrera inleverans**. | "Inlevererat: 10 st OF-101 Oljefilter. Aktuellt saldo: 13 st." Inleveransen visas överst i "Registrerade inleveranser" med referensen och "Registrerad av: Du". |
| 4.3 | Ange Antal `0`. | "Ange ett heltal större än 0 (st)." och knappen är inaktiv. |

### 4.4 Skydd mot dubbelregistrering (valfritt, tekniskt)

Samma inleverans kan aldrig registreras två gånger, även om begäran skickas
om efter ett nätverksfel. Varje inleverans har en idempotensnyckel, som
frontend skickar automatiskt. Det syns inte i gränssnittet, men kan visas med
`curl` mot API:t. Ersätt `<lösenord>` med det lösenord du valde, och
`<artikel-id>` med id:t för LF-200 från `GET /workshop/parts`.

```sh
TOKEN=$(curl -s -X POST http://localhost:8000/auth/login -H 'Content-Type: application/json' -d '{"email":"admin@example.com","password":"<lösenord>"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')
```

```sh
KEY=$(python3 -c 'import uuid;print(uuid.uuid4())')
```

Kör sedan samma anrop två gånger:

```sh
curl -s -o /dev/null -D - -X POST http://localhost:8000/workshop/receipts -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -H "Idempotency-Key: $KEY" -d '{"part_id":"<artikel-id>","quantity":3,"reference":"FS-2002"}'
```

**Förväntat:**
- första gången `201 Created`;
- andra gången `200 OK` och `idempotent-replayed: true`;
- saldot ökar bara en gång, och bara en inleverans med FS-2002 finns i listan.

Samma nyckel med ett annat antal ger `409` ("Idempotency-Key has already
been used for a different receipt"). Utan nyckel blir svaret `422`.

## 5. Uttag (som tekniker)

Logga ut och logga in som `tekniker@example.com`. Gå till fliken **Materialuttag**.

| Steg | Gör så här | Förväntat resultat |
|---|---|---|
| 5.1 | Välj arbetsorder `AO-2026-001 – Service bil 12`. | Sökfältet för artikel aktiveras. |
| 5.2 | Sök på aliaset `OLJ-100` och tryck Enter. | Artikeln OF-101 Oljefilter väljs, och fokus flyttas till Antal. |
| 5.3 | Ange Antal `2` och klicka **Registrera uttag**. | "Registrerat: 2 st OF-101 Oljefilter på arbetsorder AO-2026-001. Aktuellt saldo: 11 st." |
| 5.4 | Försök ta ut fler än saldot, till exempel `50`. | Varning om att antalet överstiger saldot. Om uttaget skickas avvisas det, och saldot ändras inte. |
| 5.5 | Gå till flikarna **Inleverans**, **Avstämning** och **Artiklar**. | Teknikern ser listorna, men inga formulär för inleverans, avstämning eller ny artikel. |

Under **Arbetsordrar** visar "Visa (n)" vilka uttag som gjorts på arbetsordern.

## 6. Inventeringsavstämning (som kundadministratör)

Logga in som `admin@example.com` och gå till fliken **Avstämning**.

| Steg | Gör så här | Förväntat resultat |
|---|---|---|
| 6.1 | Sök `OF-101`, ange Faktiskt antal `9`. | "Registrerat saldo 11 st, räknat 9 st: differens -2." |
| 6.2 | Klicka **Registrera avstämning**. | "Räkningen för OF-101 registrerades och väntar på granskning. Lagret är oförändrat." Fliken visar "Avstämning (1)", och Översikt visar en väntande avstämning. |
| 6.3 | Klicka **Godkänn** på raden. | Inget sparas än. En bekräftelse visas under raden: "Godkänn avstämningen för OF-101? Lagersaldot ändras från 11 till 9 (differens -2). Beslutet kan inte ångras." |
| 6.4 | Klicka **Bekräfta godkännande**. | "Avstämningen godkändes. Lagersaldot för OF-101 är nu 9 st." Raden flyttas till "Godkända" med "Granskad av" och tidpunkt. |
| 6.5 | **Avbryt** och Esc | Öppna en bekräftelse och klicka **Avbryt** eller tryck Esc: inget skickas. |

### 6.6 Spärr när saldot har ändrats sedan räkningen

1. Registrera en räkning för `LF-200` med Faktiskt antal `8`.
2. Gå till **Inleverans** och registrera 5 st `LF-200`.
3. Gå tillbaka till **Avstämning**.

**Förväntat:**
- raden får en varning: "Saldot för LF-200 har ändrats sedan räkningen (… → nu …). Godkännande är spärrat – avslå och registrera en ny räkning.";
- **Godkänn** är inaktiv, men **Avslå** fungerar;
- efter **Avslå** och **Bekräfta avslag** visas "Avstämningen avslogs. Lagret är oförändrat.", och raden flyttas till "Avslagna".

## 7. Användarspårbarhet (som läsare)

Logga in som `lasare@example.com`. Läsaren kan inte ändra något, men ser vem
som gjort vad.

| Var | Förväntat resultat |
|---|---|
| **Översikt**, "Senaste 10 uttagen" | Uttaget av OF-101 med "Registrerad av" `tekniker@example.com`. |
| **Materialuttag** | Samma uttag med tidpunkt, arbetsorder och `tekniker@example.com`. Inget formulär. |
| **Inleverans** | Inleveranserna med referens och `admin@example.com`. Inget formulär. |
| **Avstämning** | "Registrerad av" och "Granskad av" visar `admin@example.com`. Inga knappar för att godkänna eller avslå. |
| **Artiklar** → **Visa historik** på OF-101 | Nummerhistoriken med "Ändrad av" `admin@example.com` för varje ändring. |

Den inloggade användaren visas alltid som "Du". Avstämningar som gjordes
innan skaparen började sparas visas som "Okänd (före spårning)".

## 8. Kända begränsningar att känna till under demon

- **Menyn:** varje roll ser bara sidor den har behörighet till. Läsaren ser
  bara "Verkstad". Teknikern ser "AI-assistent" och "Verkstad".
- **Mobil:** breda tabeller, till exempel avstämningarna, måste scrollas i
  sidled på en smal skärm.
- **Rättning:** en felaktig inleverans eller ett felaktigt uttag kan inte
  rättas eller ångras som sådant, bara via en avstämning.
- **Arbetsordrar:** de kan inte avslutas, och alla har status "Öppen".
- **Lågt lagersaldo:** visas bara för artiklar som har en miniminivå på artikelkortet, och för artiklar med saldo 0 eller lägre.
- **Startsaldo:** det sparas inte som en egen spårbar händelse.
- **AI:** AI-assistenten svarar bara utifrån uppladdade PDF-dokument, inte
  utifrån verkstadsdata.
- **Kundmiljöer:** det finns inget gränssnitt för att skapa dem, se 1.4.

## 9. Efter demon

Stoppa servrarna med Ctrl+C. Ta bort demodatabasen om den inte ska användas igen:

```sh
dropdb workshop_demo
```

Ta också bort `~/skapa_demomiljo.py` om den inte behövs.
