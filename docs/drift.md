# Driftsättning av Fältkoll

Fältkoll körs på en egen server med Docker Compose. Allt som skiljer en
installation från en annan står i `.env`, så samma filer fungerar hos vilken
svensk eller EU-baserad leverantör som helst. Domänen är `havra.se`,
registrerad hos Strato, och appen ligger på `app.havra.se`. Servern är en
VPS hos GleSYS i Sverige.

## 1. Vad som körs

| Tjänst | Vad den gör | Nåbar utifrån |
|---|---|---|
| `web` | Caddy: hämtar och förnyar HTTPS-certifikatet själv, skickar http vidare till https, visar appen och skickar `/api/*` till backend | Ja, port 80 och 443 |
| `backend` | API:t (FastAPI) med `ENVIRONMENT=production` | Nej, bara via `web` |
| `migrate` | Kör `alembic upgrade head` och avslutas; backend startar först när den lyckats | Nej |
| `db` | PostgreSQL 17 | Nej |
| `backup` | Säkerhetskopierar databas och uppladdade filer varje dag | Nej |
| `ollama` | Lokal AI, bara med `--profile ai` | Nej |

Databasen, backend och säkerhetskopiorna ligger i ett internt nätverk utan
väg ut till internet. Backend körs som en vanlig användare, med skrivskyddat
filsystem utom `/app/storage` och utan extra rättigheter.

Data ligger i Docker-volymer: `faltkoll_db` (databasen), `faltkoll_files`
(uppladdade filer: artikelbilder, foton på arbetsordrar och dokument),
`faltkoll_caddy_data` (certifikaten). Säkerhetskopiorna
hamnar i mappen `BACKUP_PATH` på servern.

## 2. Krav på servern

- Linux med Docker Engine 25 eller senare och Compose-tillägget
  (`docker compose version`).
- Utan AI räcker 2 processorkärnor, 4 GB minne och 40 GB disk. Med lokal AI
  behövs minst 8 kärnor och 16 GB minne, eller ett grafikkort.
- Brandväggen släpper in TCP 80 och 443 och UDP 443 (HTTP/3), och SSH bara
  från era egna adresser. Docker öppnar själv de portar som `web` publicerar;
  inga andra portar publiceras.
- Domänens A-post (och AAAA-post om servern har IPv6) pekar på servern
  **innan** första starten. Annars får Caddy inget certifikat. Hos Strato:
  skapa subdomänen `app` under domänen `havra.se`, öppna dess
  DNS-inställningar och ange serverns IP-adress som A-post (och
  IPv6-adressen som AAAA-post). Kontrollera med `dig +short app.havra.se`
  att adressen syns innan du startar.

## 3. Första installationen

```sh
git clone https://github.com/ali198ap198-ops/platform.v2.git faltkoll
cd faltkoll
cp .env.example .env
chmod 600 .env
```

Fyll i `.env`. Minst:

| Inställning | Värde |
|---|---|
| `SITE_DOMAIN` | Appens adress, `app.havra.se` |
| `ACME_EMAIL` | E-post för meddelanden om certifikatet |
| `POSTGRES_PASSWORD` | `openssl rand -hex 32` |
| `JWT_SECRET_KEY` | `openssl rand -base64 48` |

Alla inställningar förklaras i `.env.example`. Starta sedan:

```sh
mkdir -p backups
docker compose up -d --build
docker compose ps
sh deploy/smoke-test.sh
```

`smoke-test.sh` kontrollerar utifrån att HTTPS, appen, säkerhetshuvudena och
API:t fungerar. Saknas en inställning i `.env` vägrar Compose starta och
säger vilken. Är en inställning osäker vägrar backend starta och skriver
varför i `docker compose logs migrate backend`.

### Formulär från webbplatsen

Formulären på havra.se ("Kom igång", "Boka ett möte") kan skicka direkt
till servern: `POST /api/public/requests`. Förfrågningarna syns för
plattformsadministratören under Feedback → Från webbplatsen. Webbplatsens
adress måste stå i `WEBSITE_ORIGINS` i `.env` (standard
`https://havra.se,https://www.havra.se`), och på webbplatsen sätts
`<meta name="havra-form-endpoint" content="https://app.havra.se/api/public/requests">`.
Varje IP-adress får skicka fem i timmen; adressen sparas bara ett dygn.

## 4. De första användarna

Plattformsadministratören skapar kundmiljöer. Varje kundmiljö får en egen
administratör, som sedan lägger upp kontor, lager, tekniker och läsare i
appen.

```sh
docker compose exec backend python -m app.manage create-platform-admin --email it@example.se
docker compose exec backend python -m app.manage create-tenant \
    --name "Verkstaden AB" --slug verkstaden --admin-email chef@verkstaden.se
```

Lösenordet frågas efter två gånger. Det måste vara minst 12 tecken och får
inte innehålla e-postadressens första del. I ett skript skickas det i stället
på standard in, så att det inte syns i processlistan:

```sh
printf '%s\n' "$LOSENORD" | docker compose exec -T backend python -m app.manage create-tenant ...
```

## 5. Uppdatera till en ny version

```sh
docker compose exec backup sh /usr/local/bin/faltkoll-backup once
git pull
docker compose up -d --build
sh deploy/smoke-test.sh
```

`migrate` kör de nya databasmigrationerna innan den nya backend startar. Om
en migration misslyckas startar inte backend, och den gamla versionen är
redan stoppad: läs `docker compose logs migrate`, och återställ vid behov
säkerhetskopian från första raden (avsnitt 7).

Sätt gärna `FALTKOLL_VERSION` i `.env` till den version som körs (till
exempel git-taggen), så får avbildningarna samma namn.

Telefonerna hämtar den nya versionen av appen själva och visar "En ny
version av Fältkoll är hämtad" med knappen Uppdatera (avsnitt 13). Ändringar
som väntar på telefonerna försvinner inte vid en uppdatering, och de skickas
till den nya versionen. Gör därför aldrig en downgrade av databasen för att
backa en version (den raderar data; se `PROJECT_GUIDE.md`, avsnitt 4):
återställ säkerhetskopian i stället.

## 6. Säkerhetskopior

`backup` gör varje dag klockan `BACKUP_TIME` (svensk tid som standard):

- `faltkoll-db-<tid>.dump`: hela databasen (`pg_dump`, kontrolleras med
  `pg_restore --list` innan den sparas);
- `faltkoll-files-<tid>.tar.gz`: alla uppladdade filer.

Kopior äldre än `BACKUP_KEEP_DAYS` dagar tas bort. Filerna kan bara läsas av
root, eftersom de innehåller lösenordshashar och kunddata.

**Kopiorna ligger på samma server som databasen.** Kopiera dem dessutom
till en annan plats, till exempel lagring hos en annan leverantör eller i
ett annat datacenter inom EU, med `rsync` eller `rclone` från serverns
crontab. Vilken plats det blir är ett beslut som återstår.

Kontrollera att kopiorna fungerar:

```sh
docker compose ps backup                 # "healthy" = en kopia lyckades senaste dygnet
docker compose logs backup               # en rad per kopia, och "BACKUP FAILED" vid fel
docker compose exec backup sh /usr/local/bin/faltkoll-backup once   # en kopia nu
```

`backup` är "starting" tills första kopian är gjord.

## 7. Återställa en säkerhetskopia

Allt som sparats efter kopian försvinner. Stoppa allt som skriver, återställ
och starta igen:

```sh
docker compose stop web backend backup
docker compose run --rm --no-deps -v faltkoll_files:/restore-files \
    backup sh /usr/local/bin/faltkoll-restore 20261205-023000
docker compose up -d
sh deploy/smoke-test.sh
```

Utan tid listar kommandot de kopior som finns. Databasen återställs i en
enda transaktion: misslyckas något blir den kvar som den var. CI provar
varje ändring med en kopia som återställs på det här sättet.

Kopian ska återställas med samma version av Fältkoll som gjorde den, eller
en nyare: `migrate` lyfter den då till aktuell version när stacken startar.

## 8. Loggar och övervakning

- `docker compose logs -f backend` visar en JSON-rad per anrop med metod,
  sökväg, status, tid och `request_id`. Samma `request_id` står i svaret
  (`X-Request-ID`) och i felmeddelandet en användare ser vid ett serverfel.
- `docker compose logs -f web` visar Caddys åtkomstlogg. Cookies och
  `Authorization` loggas aldrig.
- Loggarna roteras automatiskt (5 filer om 10 MB per tjänst).
- Låt en övervakningstjänst anropa `https://<domän>/api/health/ready`. Den
  svarar 200 när databasen svarar och är migrerad, annars 503.

## 9. Lokal AI (valfritt)

```sh
docker compose --profile ai up -d
docker compose exec ollama ollama pull llama3.1:8b
docker compose exec ollama ollama pull nomic-embed-text
```

Utan AI fungerar allt utom AI-assistenten och indexeringen av dokument:
uppladdade PDF-filer sparas men får status "failed".

## 10. Byta domän

Peka den nya domänen på servern, ändra `SITE_DOMAIN` i `.env` och kör
`docker compose up -d`. Caddy hämtar ett nytt certifikat och backend tillåter
den nya adressen. Alla användare behöver logga in igen, eftersom
inloggningscookien hör till den gamla domänen.

## 11. Felsökning

| Symptom | Orsak och åtgärd |
|---|---|
| Webbläsaren varnar för certifikatet | DNS pekar inte på servern ännu, eller port 80/443 är stängd. Se `docker compose logs web`. |
| `/api/health/ready` svarar 503 "not migrated" | `migrate` har misslyckats: `docker compose logs migrate`. |
| Backend startar inte, "Invalid production configuration" | En inställning i `.env` är osäker; felet säger vilken. |
| Inloggning svarar 429 | För många felaktiga försök på kort tid. Vänta den tid `Retry-After` anger (högst `LOGIN_WINDOW_MINUTES`). |
| Alla inloggade blev utloggade | `JWT_SECRET_KEY` har ändrats, eller en stulen inloggning upptäcktes för en användare (då bara den användaren). |

## 12. Prova hela stacken lokalt

Med `SITE_DOMAIN=localhost` skapar Caddy ett eget certifikat i stället för
att fråga Let's Encrypt. Så gör CI:

```sh
sed -e 's/^SITE_DOMAIN=.*/SITE_DOMAIN=localhost/' \
    -e 's/^ACME_EMAIL=.*/ACME_EMAIL=dev@example.com/' \
    -e "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" \
    -e "s#^JWT_SECRET_KEY=.*#JWT_SECRET_KEY=$(openssl rand -base64 48 | tr -d '\n')#" \
    .env.example > .env
mkdir -p backups
docker compose up -d --build --wait web
SMOKE_CREATE_TENANT=1 sh deploy/smoke-test.sh
docker compose down --volumes
```

Webbläsaren varnar för det lokala certifikatet; det är väntat.

## 13. Telefonerna

Appen är en webbapp. Den öppnas på `https://<domän>` i telefonens
webbläsare och kan läggas till på hemskärmen (i Chrome via menyn, i Safari
via Dela). Ingen appbutik behövs.

- **Utan täckning.** När någon har loggat in en gång finns appen och den
  användarens jobb, artiklar och platser på telefonen. Ändringar sparas där
  och skickas när nätet kommer tillbaka; toppraden visar hur många som
  väntar. Inloggning kräver nät.
- **Delade telefoner.** Logga ut efter passet. Utloggningen tar bort det
  användaren har sparat på telefonen, men ändringar som inte har skickats
  ligger kvar tills samma person loggar in igen. Appen frågar därför före en
  utloggning med väntande ändringar.
- **En borttappad telefon.** Avaktivera användaren under Användare: alla
  inloggningar upphör, och ändringar som skickas därifrån tas inte emot.
- **Uppdateringar.** Webbservern skickar `sw.js` och `index.html` utan
  cache (`deploy/Caddyfile`), så telefonerna märker en ny version nästa gång
  appen öppnas eller inom en timme. Filerna under `/assets/` har versionen
  i namnet och cachas ett år.
- **Dubbletter.** Varje ändring har en nyckel, och servern sparar nycklarna
  i 30 dagar (`idempotency_records`). En ändring som skickas igen inom den
  tiden görs inte två gånger.
