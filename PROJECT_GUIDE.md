# Fältkoll (platform.v2) - Project Guide

Working guide for developers and AI coding assistants. Read it before
changing code. Product direction is in `DEVELOPMENT_ROADMAP.md`.

Status as of 2026-12-06: all eleven steps of the production plan are
merged. What changed since the original is summarised in
`docs/andringar.md`.

## 1. Product direction

Fältkoll is the work order, the stock and the invoice basis of a workshop
with technicians in the field. The direction, what is done and what is
left are in `DEVELOPMENT_ROADMAP.md`. In short:

- **No extra step for the technician** compared with today: open the job,
  Påbörja, scan what is used, write what was done, Klar.
- **Stock that can be trusted:** every withdrawal is linked to a part, a
  location, a work order, a user and a time; the ledger is never
  rewritten, and differences are found by counting and corrected
  traceably.
- **The ERP invoices:** Fältkoll makes the invoice basis; Pyramid (or
  another system through its own adapter) makes the invoice.
- **Works without coverage:** what the technician and the warehouse do
  works offline and arrives once.
- **AI supports** interpreting data that is already registered correctly.
  It cannot know that a part was taken if the withdrawal was never
  registered, and it is not the main product.

## 2. Architecture

| Part | Technology |
|---|---|
| Backend | Python, FastAPI, SQLAlchemy 2, Pydantic 2; access token JWT (HS256, 15 min) plus rotating refresh token in an httpOnly cookie |
| Database | PostgreSQL 17, migrations with Alembic |
| Frontend | React 19, TypeScript, Vite; lint with oxlint; tests with `node --test` |
| AI | Local Ollama: `llama3.1:8b` (chat), `nomic-embed-text` (embeddings), RAG over uploaded PDFs |
| Multi-tenancy | All data is filtered on `tenant_id`; composite foreign keys `(id, tenant_id)` prevent cross-tenant references in the database |

### Layout

```text
backend/
  app/
    main.py              create_app(): middleware and one router per domain
    manage.py            server commands: create-platform-admin, create-tenant
    all_models.py        every ORM model; `metadata` for Alembic and tests
    core/config.py       settings (pydantic-settings, reads backend/.env);
                         refuses to start in production with unsafe values
    core/logging.py      text or JSON log lines with the request id
    core/middleware.py   request id, security headers, access log, 500 handler
    core/client_ip.py    client IP behind TRUSTED_PROXY_HOPS reverse proxies
    core/system_router.py  GET /, GET /health and GET /health/ready
    core/idempotency.py  Idempotency-Key on every write (offline replay)
    database.py          engine, SessionLocal, Base, get_db
    security/            tokens, passwords, roles and permissions;
                         session_service.py (login, refresh, logout,
                         throttling), auth_router.py (/auth),
                         users_router.py (/users)
    tenants/             tenant model and router (/tenants)
    audit/               audit log: model, record(), router (/audit-log)
    conversations/       conversations, messages and router (/ai/chat, /conversations)
    services/            Ollama client, AI router, knowledge base (documents,
                         chunks, RAG) with router (/knowledge/documents)
    workshop/            Workshop module, see "Workshop backend" below
      common.py            transactions, 409 translation, part and work order locks
      dependencies.py      WorkshopActor: tenant, user and role of the caller;
                           one dependency per workshop permission
      work_order_service.py  work orders, clock, completion, invoice basis
      parts_service.py     parts, primary numbers and aliases
      stock_service.py     withdrawals, receipts, returns
      reconciliation_service.py  single counts (avstämning) and their review
      stock_count_service.py  stock counts (inventering): many balances,
                           many counters, reviewed and approved as a whole
      open_counts.py       whether stock is in an open stock count
      registry_service.py  customers, machine cards, technicians, user identities
      integration/         Pyramid: fields, settings, file reading and
                           writing, the adapter, import and export
      routers/             one router per area, all under /workshop
  migrations/            Alembic
  tests/                 pytest (every warning is an error, see pytest.ini)
  ruff.toml              lint rules: `ruff check .`
  Dockerfile             the API image
  requirements.txt       what the server needs; requirements-dev.txt adds
                         the test and lint tools
deploy/
  Caddyfile              HTTPS, the app and /api for the web image
  web.Dockerfile         builds the frontend into a Caddy image
  backup.sh, restore.sh  daily backups and restoring them
  smoke-test.sh          checks a running stack from the outside
docker-compose.yml       production stack; settings in .env (.env.example)
.github/workflows/ci.yml  CI (see 5.5)
frontend/
  src/main.tsx           loads the styles, sets the colour theme, starts the app
  src/app/               sign-in, the frame (menu, top bar), routes and addresses
  src/api/               the API client with its cache, the session, error texts
  src/design/            design system: tokens, base styles, components, theme
  src/field/             the technician's pages ("Mina jobb", the job on site)
  src/office/            the office's pages (work orders, customers, prices,
                         Pyramid)
  src/warehouse/         the stock pages ("Lager")
  src/setup/             "Lägg upp lagret": the company's own lists (articles
                         with balances, customers, machines) read in from
                         Excel or CSV (backend app/workshop/setup_import.py)
  src/admin/             users and the audit log
  src/ai/                AI assistant and documents, a module of its own
  src/offline/           the phone's storage (IndexedDB), the queue of
                         changes, sync and its status in the top bar
  src/shared/            types, roles, texts and helpers used by several areas
  build/serviceWorker.ts  writes dist/sw.js, which keeps the app offline
  public/                icons and the web app manifest
  tests/                 node --test tests
  e2e/                   Playwright end-to-end tests (see e2e/README.md)
docs/
  drift.md               running a server: install, update, backups
  demo-guide.md          the demo company and a walk through every role
  andringar.md           everything that changed since the original
```

### Configuration

Settings are read from `backend/.env` through pydantic-settings.
Environment variables take precedence over `.env`. `.env` is never
committed.

| Variable | Default | Purpose |
|---|---|---|
| `ENVIRONMENT` | `development` | `development`, `test` or `production` |
| `DATABASE_URL` | local `ai_platform` | Application database |
| `TEST_DATABASE_URL` | local `ai_platform_test` | Test database; all its tables are dropped by the tests |
| `JWT_SECRET_KEY` | development key | Signing key for access tokens, at least 32 characters in production |
| `ACCESS_TOKEN_MINUTES` | `15` | Lifetime of an access token (1 to 60) |
| `REFRESH_TOKEN_DAYS` | `30` | Lifetime of a refresh token (1 to 90); each refresh replaces it |
| `COOKIE_SECURE` | `false` | Send the refresh cookie over HTTPS only; must be `true` in production |
| `API_ROOT_PATH` | empty | Path prefix the reverse proxy serves the API under, for example `/api`; also the refresh cookie's path |
| `CORS_ORIGINS` | `http://localhost:5173` | Comma-separated browser origins allowed to call the API; only `https://` origins in production |
| `LOGIN_MAX_FAILURES_PER_EMAIL` | `5` | Failed logins per e-mail address before a pause |
| `LOGIN_MAX_FAILURES_PER_IP` | `20` | Failed logins per IP address before a pause |
| `LOGIN_WINDOW_MINUTES` | `15` | Window for both limits above |
| `TRUSTED_PROXY_HOPS` | `0` | Reverse proxies whose `X-Forwarded-For` is trusted for the client IP |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING` or `ERROR` |
| `LOG_FORMAT` | `text` | `text`, or `json` for one JSON object per line |
| `API_DOCS` | `true` | Interactive API docs at `/docs`; must be `false` in production |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | local | Local Ollama server and chat model |
| `STORAGE_DIR` | `storage` | Uploaded files: part images, work order photos, knowledge documents. In the Docker setup a volume that the backup includes |
| `WORKSHOP_HOURLY_RATE` | `895` | Labour rate per hour excluding VAT, until the company saves its own prices under "Priser" |
| `WORKSHOP_TRAVEL_RATE` | empty | Price per hour of travel time excluding VAT; empty bills travel at the order's hourly rate. A default like the one above |
| `WORKSHOP_CALLOUT_FEE` | empty | Price per call-out (framkörning) excluding VAT; empty leaves the rows for the office to price. A default |
| `WORKSHOP_MILEAGE_RATE` | empty | Price per kilometre excluding VAT; empty leaves the rows for the office to price. A default |
| `WORKSHOP_VAT_PERCENT` | `25` | VAT on the invoice basis, 0–100. A default |
| `WORKSHOP_TIMEZONE` | `Europe/Stockholm` | The workshop's time zone (IANA name): what "today" is when a batch counts as expired; checked at start |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_SECURITY`, `MAIL_FROM` | empty, `587`, empty, empty, `starttls`, empty | E-mail from the app (`app/workshop/mail.py`). Empty `SMTP_HOST`: outside production a mail is only logged; in production sending is off (503) and the app says so. `MAIL_FROM` is required in production when `SMTP_HOST` is set |
| `PDF_FONT_DIR` | `/usr/share/fonts/truetype/dejavu` | Folder with `DejaVuSans.ttf` and `DejaVuSans-Bold.ttf` for the PDFs. The Docker image installs them (`fonts-dejavu-core`). Without them, outside production, the PDFs use Helvetica, which prints characters outside Windows-1252 (such as Ł or ő) as "?" |

With `ENVIRONMENT=production` the backend refuses to start, and names every
problem, if `JWT_SECRET_KEY` is the development key or shorter than 32
characters, `DATABASE_URL` is the default, `COOKIE_SECURE` is false,
`CORS_ORIGINS` is empty or holds `*` or a non-https origin, `API_DOCS` is
true, or `PDF_FONT_DIR` lacks the two DejaVu fonts.

## 3. Implemented functionality

### Platform

- Sessions (`security/session_service.py`, `security/auth_router.py`):
  - `POST /auth/login` returns a short-lived access token for the
    `Authorization` header and sets a refresh token in the httpOnly,
    `SameSite=Strict` cookie `faltkoll_refresh`, limited to the `/auth`
    path. Only the SHA-256 hash of a refresh token is stored
    (`refresh_tokens`).
  - `POST /auth/refresh` replaces the refresh token with a new one and
    returns a new access token. A refresh token that was already replaced
    is treated as stolen: every session of that user ends. The exception
    is a token replaced less than 30 seconds earlier whose replacement is
    still valid: two tabs refreshing at once, or a request retried after
    its answer was lost. It gets a new pair of its own.
  - Expired refresh tokens are deleted at the next login or refresh.
  - `POST /auth/logout` revokes the refresh token and deletes the cookie.
  - Failed logins are recorded in `login_attempts`. After
    `LOGIN_MAX_FAILURES_PER_EMAIL` failures for an address, or
    `LOGIN_MAX_FAILURES_PER_IP` from one IP, within
    `LOGIN_WINDOW_MINUTES`, login answers 429 with `Retry-After`. A
    successful login resets the count for the address. Rows older than one
    day are deleted. An unknown address takes as long as a wrong password.
  - A deactivated user or tenant is rejected on every request, and their
    refresh tokens stop working.
  - Passwords are 12 to 128 characters, have at least 4 different
    characters and do not contain the local part of the e-mail address.
  - `POST /auth/password` changes your own password and ends every other
    session. `POST /users/{id}/password` lets an administrator set a new
    password; it and deactivation end all of that user's sessions.
  - The frontend (`frontend/src/api/session.ts`) keeps the access token in
    memory and in the tab's `sessionStorage` (never `localStorage`), so a
    reload keeps the tab signed in. A new tab gets its token from the
    refresh cookie. On a 401 it refreshes once and retries the request,
    and signs out with a message when the refresh fails.
- Operations (`core/`):
  - `GET /health` answers 200 while the process runs (liveness).
    `GET /health/ready` answers 200 only when the database answers and is
    migrated to the head revision, otherwise 503 with the reason.
  - Every response carries `X-Request-ID` (a valid incoming one is kept)
    and the headers `X-Content-Type-Options`, `X-Frame-Options`,
    `Referrer-Policy`, `Cross-Origin-Opener-Policy` and
    `Permissions-Policy`.
  - One access log line per request with method, path, status and
    duration. An unhandled error is logged with its stack trace and
    answers 500 with the request id, never with the error text.
- User management, roles and permissions (see Roles below). The database
  accepts only the six roles (`ck_users_role`).
- Audit log (`app/audit/`, table `audit_log`):
  - `record()` adds an entry to the caller's transaction, so the change and
    its entry are saved together or not at all. A refused or failed change
    leaves no entry.
  - Recorded: tenant created; user created, role changed, deactivated,
    activated, password set by an administrator, own password changed; a
    copied refresh token detected; part price changed; the company's
    prices changed; every adjustment of an invoice basis (hours, hourly
    rate, travel rows, part prices on the order, the work text), work order
    reopened, marked invoiced (with net, VAT and total); a customer or
    machine changed, archived or restored; stock count approved or
    rejected (expected, counted, difference, who counted, the lot); a
    part's tracking changed (from, to, the lots its stock was put into);
    a lot's best-before date corrected; the Pyramid settings changed, an
    import (with every customer or part it changed) and an export.
  - Each entry has the time, tenant, the user who did it (none for
    `python -m app.manage`, whose entries say `"via": "kommandorad"`), the
    thing changed, the details (old and new value), and the request's
    `X-Request-ID`. Passwords are never written.
  - A trigger refuses UPDATE and DELETE on `audit_log`.
  - `GET /audit-log` (`MANAGE_USERS`): newest first, `limit` up to 200,
    `before` for older pages, and filters `action` (repeatable),
    `entity_type`, `entity_id`. A customer administrator sees their own
    tenant; a platform administrator sees all, or one with `tenant_id`.
    The frontend page "Ändringslogg" (`src/admin/AuditLogPage.tsx`) shows it to
    administrators.
- Multi-tenancy with tenant isolation for conversations and documents.
- AI chat via Ollama with conversation history.
- PDF upload, text extraction, indexing, RAG search, document list and
  reindexing.

### Workshop backend (`backend/app/workshop/`)

All workshop data belongs to one tenant. Every lookup is filtered on the
logged-in user's tenant, and composite foreign keys `(id, tenant_id)` stop
records from referring to another tenant's data. The user recorded on a
record is always taken from the logged-in session, never from the request.

#### Work orders and the job flow (`work_order_service.py`)

- Create and list. The order number is unique per tenant; when it is left
  out the next free number is used (from 1001).
- A work order can point at a machine (`machines`, machine number unique per
  tenant, owned by a `customers` row) and be assigned to a technician or
  admin of the tenant.
- The office plans a job with a `priority` (`low`, `normal`, `high`,
  `urgent`; default `normal`) and an optional `planned_date`, when
  creating it or later with PATCH.
- Status: `open` -> `in_progress` <-> `paused` -> `completed` -> `invoiced`.
  `start` assigns the job to the user if it is free; a technician may not
  work on a job assigned to someone else (403). `complete` stops the clock
  and sets `billed_hours` to every started quarter of the time worked (at
  least 0.25). The office adjusts the invoice basis while `completed` (see
  Office and invoicing below), can `reopen` it, or mark it `invoiced`.
  Withdrawals, returns and receipts to a closed order give 409.
- The office changes the description and the machine of an order until
  it is completed. An archived machine, or a machine of an archived
  customer, gets no new orders (409).
- The clock is a list of work sessions (`work_sessions`), see below.
  Opening a job never starts it; "Påbörja" does.
- `GET /workshop/work-orders/{id}` returns customer, machine, the machine's
  closed jobs (history), the work sessions, travel rows, photos, priced
  lines (withdrawals minus returns), hours, labour, travel, parts and
  total, and `basis`: the invoice basis with VAT (below).
- Unused material goes back with `POST /workshop/returns` (never more than
  is on the order).

#### Field service: clock, travel, photos and machine history (`work_order_service.py`, `field_service.py`)

- **Work sessions.** `start` opens a session for the caller and `pause` or
  `complete` ends it, so a job paused over several days keeps every
  stretch of work, with who worked and when, to the second. The time
  worked is the sum of the sessions (`seconds` of finished ones, up to
  now for the running one).
  - A person has at most one running clock: starting a job pauses the
    caller's clock on another job first. Both jobs are locked in id order.
  - A job has at most one running session. Starting a job whose clock runs
    for someone else gives 409; the office or that person pauses it first.
  - Two partial unique indexes in the database enforce both rules, also
    under concurrent starts (409 "Try again").
  - Time worked before sessions existed is one session without user or
    start (from the migration).
  - **Times from the phone.** `start`, `pause` and `complete` take an
    optional `at` (a time with zone): when the button was pressed, for a
    press made without a connection and sent later. A time in the future
    counts as now; one more than 30 days old is refused (422). A session
    never starts before the end of the caller's previous one, and
    `completed_at` is never before the last session's end, so presses sent
    out of order cannot make overlapping or negative time.
- **Work text written at the same time.** PATCH with `work_text` may send
  `work_text_based_on` (the text the writer started from) and
  `work_text_edited_at` (when it was written). If the order's text has
  changed since `based_on`, the later of the two edits wins and the other
  is kept in `work_order_text_versions` (reason `replaced` or
  `older_edit`), shown under "Tidigare versioner av texten" in the job,
  so nothing written is lost. Without `based_on` the text is simply
  replaced, as before. `work_text_edited_at` and `work_text_edited_by` on
  the order say who wrote the current text and when.
- **Travel and call-outs** (`work_order_charges`): travel time in hours
  (quarter hours, at most 24 on a row), call-outs (whole numbers, at most
  10) and mileage in kilometres (one decimal, at most 5 000), with an
  optional note. They are priced when the work order is read: the row's
  own price set by the office, else the company's price for the kind
  (travel time without a travel rate: the order's hourly rate). A row
  without a price is left out of the total and counted in
  `unpriced_charges`; the invoice basis says "pris saknas" on it, and the
  order cannot be invoiced until it has one.
- **Photos** (`work_order_photos`): kind `damage`, `nameplate`,
  `finished` or `other`, with an optional caption. JPEG, PNG or WebP up to
  15 MB, turned upright, scaled to at most 2048 px (a nameplate stays
  readable) and stored as WebP without metadata under
  `STORAGE_DIR/work-order-photos/<tenant>/`. The photo row also points at
  the order's machine, so the machine card shows it. A file is written
  before its row and removed if the row cannot be saved; a removed
  photo's file is deleted after the commit. Files are served only through
  the API, to logged-in users of the tenant.
- Who may add and remove them: technicians on their own and unassigned
  jobs, the office on any job (the same rule as the work text). Only the
  person who added a row or photo, or the office, removes it, and the
  removal is in the audit log. Technicians change travel until the job is
  completed, the office until it is invoiced; photos until it is invoiced.
- **Machine history** (`GET /workshop/machines/{id}/history`, and in the
  work order): the machine's completed and invoiced jobs, newest first,
  with the work text, who completed it, the parts fitted (withdrawn minus
  returned) and the photos.

#### Office and invoicing (`billing.py`, `work_order_service.py`, `field_service.py`)

Fältkoll makes the invoice basis; the invoice itself is made in the ERP
(Pyramid). All prices exclude VAT.

- **The company's prices** (`workshop_settings`, one row per tenant;
  `GET /workshop/prices`, `PUT /workshop/prices` with `INVOICE`): hourly
  rate, travel rate, call-out fee, mileage rate per km and VAT. Until a
  company saves its own, the `WORKSHOP_*` settings are used
  (`configured: false`). Every change is in the audit log
  (`prices.changed`, each price before and after).
- **Which price applies**, as the order is read:
  - Labour: the order's `hourly_rate`, else the customer's, else the
    company's (`rate_source` says which).
  - Travel time: the row's `unit_price`, else the company's travel rate,
    else the order's hourly rate. Call-outs and mileage: the row's price,
    else the company's, else none.
  - Parts: the office's price on this order (`work_order_part_prices`),
    else the part's sales price, less the customer's
    `parts_discount_percent`.
  - Amounts are rounded to whole öre, halves up, per row; VAT is the net
    amount times the VAT rate, rounded the same way.
- **The billing queue.** A completed order is adjusted before it is
  invoiced, and each change is logged with the value before and after:
  billed hours (`work_order.hours_adjusted`), the order's hourly rate
  (`PATCH /workshop/work-orders/{id}` with `hourly_rate`, null for the
  customer's or company's; `work_order.rate_adjusted`), a travel row's
  quantity, price or note (`PATCH .../charges/{charge_id}`;
  `work_order.charge_adjusted`), a part's price on the order
  (`PUT .../parts/{part_id}/price`, null for the part's own;
  `work_order.price_adjusted`) and the work text
  (`work_order.text_adjusted`). Nothing can be adjusted once the order is
  invoiced (409).
- **The frozen basis** (`invoice_bases`, `invoice_basis_lines`): marking
  an order invoiced stores the basis as it is: the customer (name,
  organisation number, address, e-mail, terms), machine, work text, every
  row with quantity, price, discount and whether the office set the
  price, the net amount, VAT and total. It is refused (409) while a row
  has no price. A database trigger refuses every UPDATE and DELETE on both
  tables, so later price, customer or part changes never alter what was
  invoiced; the work order shows the frozen basis from then on
  (`basis.frozen`, `basis.billed_to`). Orders invoiced before
  `f2b8d4c6a1e3` have no frozen basis and are shown with today's prices.

#### Documents and exports (`documents.py`, `reports.py`, `tables.py`)

Every file is made when it is asked for, from the data as it is then, and
sent with `Content-Disposition: attachment` (an ASCII name and the UTF-8
name) and `Cache-Control: no-store`. Nothing is stored on the server.

- **Service report** (`GET /workshop/work-orders/{id}/service-report.pdf`,
  `servicerapport-<order number>.pdf`): the customer's copy, with no
  prices. Customer and machine, the task, the work text, working time per
  technician (the billed hours when the office has adjusted them), the
  material with batch and serial numbers, travel, call-outs and mileage,
  the photos as thumbnails (a photo whose file is gone is named instead),
  and lines for the customer's and the technician's signatures. On an
  order that is not done it says so at the top.
- **Invoice basis** (`GET /workshop/work-orders/{id}/invoice-basis.pdf`,
  `fakturaunderlag-<order number>.pdf`): the rows of the basis as the
  office sees them (see "Office and invoicing"), the customer's terms, the
  net amount, a VAT specification and the total. An invoiced order prints
  the frozen basis, with the customer as invoiced; any other order is
  marked preliminary. Rows without a price are marked and left out of the
  sum.
- Both PDFs are A4 with the company (tenant) name and the order number at
  the top of each page (and the company's logo, when it has one: `PUT
  /workshop/company-logo`, stored as a PNG of at most 600 px in
  `workshop_settings.logo_png`) and "Sida x av y" at the bottom (reportlab, with
  the fonts in `PDF_FONT_DIR`).
- **Stock value list** (`GET /workshop/reports/stock-value.csv` or
  `.xlsx`): every balance that is not zero or is flagged for a count,
  per location and per part, valued at the part's purchase price and
  sales price as they are now. Negative balances are listed with a
  negative value. The Excel file has an "Info" sheet (company, time, the
  totals, parts without a purchase price, balances below zero) and the
  sheets "Per plats" and "Per artikel".
- **Stock count report** (`GET /workshop/stock-counts/{id}/report.csv` or
  `.xlsx`): every line with system stock, counted quantity, difference,
  the value of the difference at purchase price, reason, note and who
  counted, and in Excel also the unknown goods and their resolution. It
  follows the same visibility as the count itself: during a blind count,
  someone who cannot approve sees no system stock or differences.
- **CSV** is written for Excel set to Swedish: UTF-8 with BOM, semicolons,
  decimal commas and CRLF line ends. A text that starts with `=`, `+`,
  `-`, `@`, a tab or a carriage return gets a leading `'`, so a
  spreadsheet never runs it as a formula. **Excel** (openpyxl) has a bold
  frozen header row, filters, column widths, number formats and a "Summa"
  row with `SUBTOTAL`, so the sum follows the filter; text cells are
  always stored as text.

#### Pyramid: files in and out (`integration/`)

Fältkoll makes the invoice basis; Pyramid invoices. The two systems
exchange files that the office moves by hand: invoice bases out, customers
and parts in, and the registers out when Pyramid needs them. Everything is
on the office's "Pyramid" tab (`MANAGE_INTEGRATIONS`: office and
administrators).

- **Layers.** `service.py` works with records (a dict of field values per
  customer or part, an `InvoiceRecord` per invoiced order).
  `adapter.py` defines `ErpAdapter` (read, write, write_invoices) and
  `FileAdapter`, which turns records into CSV or XML and back. An adapter
  for Pyramid's API implements the same protocol when there are API
  credentials; `adapter_for(config)` picks it, and nothing else changes.
- **Settings** (`integration_settings`, one row per company, validated by
  `IntegrationConfig` in `settings.py`): CSV or XML, the encoding
  (Windows-1252 by default, UTF-8, ISO-8859-1), the delimiter (`;` by
  default), the decimal separator, the date format, whether a CSV file has
  a header row (otherwise columns are given by position, 1–200), the units
  that new parts may have decimals in, and for every entity which column
  or element holds which field (`fields.py` lists the fields; key and
  required fields must be mapped, a field without a column is not in the
  file). For invoice files also the XML element names and the article
  numbers that Pyramid uses for labour, travel time, call-outs and
  mileage. Until the company saves its own, the defaults in
  `default_config()` apply (Swedish column names, semicolons). Every save
  is audited (`integration.settings_changed`, with the changed keys).
  Stored settings that no longer validate (after a field is removed)
  answer 409 until they are saved again.
- **Import** (`POST /workshop/integration/import/{customers|parts}`,
  multipart `file` and `dry_run`). At most 5 MB (413) and 20,000 records.
  The whole file is checked before anything is written: one error and
  nothing is saved, and the run lists every error with row, field, column
  and value. A trial run (`dry_run=true`) does everything and rolls back;
  the app enables "Importera" only after a successful trial of the same
  file. Customers match on `customer_number` (trimmed, case-insensitive);
  a customer without a number is linked when exactly one has the same
  name. Parts match on an active article number or alias; a new part gets
  the number as its primary number, and counts in whole units unless its
  unit is in the decimal units. A number that is a barcode of another part
  is refused. Empty cells never clear a value. Changes are audited per
  record (`customer.updated`, `part.price_changed` and so on, with
  `import_run_id`), and the import as a whole (`integration.imported`).
  Parts are locked for the whole tenant during an import (`claim_all_codes`),
  so a number cannot be taken in between; a conflict that still happens
  gives a failed run with `changed_during_import` and 409.
- **Reading files.** CSV: a BOM decides the encoding, otherwise the
  configured one; strict quoting; header names match case-insensitively.
  XML: read with `defusedxml` (a DTD or entities are refused,
  `forbidden_xml`); namespaces are ignored; element names match
  case-insensitively. Numbers accept spaces, NBSP and `'` as grouping;
  with a decimal comma a lone `.` is an error rather than a guess; more
  than two decimals (öre) is refused.
- **Invoice export** (`POST /workshop/integration/export/invoices`): every
  invoiced order with a frozen basis, invoiced on or after
  `export_invoices_from` (the workshop's time zone; required before the
  first export, so orders already invoiced in Pyramid stay out) and not
  exported before (`integration_run_orders`). An order whose customer has
  no customer number is skipped and listed; it goes in a later file once
  the number is set. CSV has one row per line with the order's columns
  repeated; XML nests the lines in the order. Labour, travel, call-outs
  and mileage get the configured article numbers. An advisory lock per
  tenant keeps two exports from taking the same orders. Nothing ready
  answers 409. `POST /runs/{id}/repeat` makes a new file for the same
  orders (`repeat_of`), for a file that got lost.
- **Register export** (`/export/customers`, `/export/parts`): all active
  customers or all parts, in the same layout as the import.
- **Runs** (`integration_runs`): every import, trial and export is kept,
  with the file name, size, SHA-256, a summary, the errors (the first
  500), the changes, and for exports the file itself, which can be
  downloaded again (`GET /runs/{id}/file`). `GET /runs` lists them newest
  first; `GET /invoices/pending` lists the orders the next file would
  take.
- **Error codes** in a run: `missing_column`, `duplicate_column`,
  `empty_file`, `invalid_encoding`, `invalid_csv`, `too_many_rows`,
  `forbidden_xml`, `invalid_xml`, `wrong_root`, `changed_during_import`
  for the file; `required`, `required_for_new`, `invalid_number`,
  `too_many_decimals`, `negative`, `too_large`, `over_100_percent`,
  `too_long`, `invalid_email`, `duplicate_key`, `number_is_barcode`,
  `invalid_article_number`, `duplicate_element` per row; `no_customer`
  and `no_customer_number` for skipped orders. The app shows them in
  Swedish (`frontend/src/office/erpLogic.ts`).
- Customers have a `customer_number` (Pyramid's), unique per company
  among those that have one; it is set in "Kunder och maskiner" or by an
  import.

#### Customers and machines (`registry_service.py`)

- A customer has a name, phone, address, e-mail, organisation number, its
  own hourly rate (empty: the company's), a discount on parts (0–100 %)
  and agreement terms (shown on the invoice basis).
- `PATCH /workshop/customers/{id}` and `PATCH /workshop/machines/{id}`
  change the fields sent (a machine can get another owner); every change
  is logged with the value before and after (`customer.updated`,
  `machine.updated`).
- `POST .../{id}/archive` and `.../{id}/restore` (`MANAGE_REGISTRY`): an
  archived customer gets no new machines or orders, an archived machine
  no new orders; the history and the orders it already has stay. Both are
  in the audit log.

#### Parts and part numbers (`parts_service.py`)

- Create (article number, name, optional description, start stock) and
  list. Stock can never become negative (database CHECK).
- Every part has a unit (`st` by default, `l`, `m`, `kg`, ...). With
  `whole_units` (default) every quantity of the part must be whole; parts
  sold by the litre or metre set it to false and take up to three
  decimals. All quantity columns are `numeric(12, 3)`; the API sends
  quantities as JSON numbers and money as decimal strings. A decimal for a
  whole-unit part gives 422 (`check_quantity` in `common.py`).
- Sales price (`unit_price`) and an optional purchase price; a change of
  either is written to the audit log (`part.price_changed`, with `price`
  `sales` or `purchase`). An optional minimum level: `below_minimum` is
  true while stock is under it.
- Barcodes (`part_barcodes`, `POST/DELETE /workshop/parts/{id}/barcodes`):
  any number per part, each with its symbology (EAN-13, EAN-8 and UPC-A
  have their check digit verified, Code 39 its character set), the
  package it is printed on and the units one scan means (`factor`, e.g. a
  box of 100). A code is unique per tenant and is never also an active
  article number or alias: every operation that gives a part a code takes
  an advisory lock on the code first (`claim_code`) and then checks both
  tables.
- An image (`PUT/DELETE/GET /workshop/parts/{id}/image`): JPEG, PNG or
  WebP up to 15 MB, decoded with Pillow, turned upright, scaled to at most
  1600 px and stored as WebP without metadata (no GPS position from phone
  photos) under `STORAGE_DIR/part-images/<tenant>/`. Every upload gets a
  new file name; the old file is removed after the commit.
- Creating a part also creates its first primary number, with the creator
  and time recorded.
- Part numbers and aliases (table `part_numbers`):
  - one active primary number per part, plus optional aliases;
  - active numbers are unique per tenant, compared as `upper(btrim(number))`;
  - the primary number can be changed, optionally keeping the old one as an
    alias;
  - aliases can be retired; the full history is kept with a stable order
    (`sequence`) and records who made each change and when;
  - retired numbers can be reused by another part;
  - tabs, line breaks, invisible characters and special spaces are rejected
    (`part_number_rules.py`);
  - conflicts return 409.

#### Receipts (inleverans) (`stock_service.py`)

- Material received into stock, linked to part, user and time, with an
  optional free-text reference (max 100 characters) such as a delivery note
  or purchase order number. There is no supplier or purchase order model.
- Goods go to a location (`location_id`; default: the part's location,
  else the company's default). A receipt with a `work_order_id` goes
  straight onto that work order: it is received at the location and taken
  out again as a withdrawal in the same transaction.
- Stock is increased atomically under the same row lock as withdrawals and
  reconciliations, so a pending count at that location becomes stale after
  a receipt.
- A receipt that would take stock above the largest `numeric(12, 3)`
  value returns 409.
- Receipts are never changed or deleted. There is no reversal (see 6).
- **Idempotency.** Registration requires an `Idempotency-Key` header (a UUID
  chosen by the client for one logical receipt). The key is unique per
  tenant in the database (`uq_stock_receipts_tenant_idempotency_key`).
  - Repeating the same request (same key, part, quantity, reference and
    user) returns the original receipt with 200 and
    `Idempotent-Replayed: true`; stock is not changed again.
  - Reusing the key for different content returns 409.
  - A missing or invalid key returns 422.
  - Concurrent requests for the same part are serialized by the part's row
    lock; any other race is caught by the unique constraint.
  - The frontend keeps the key while the same receipt is retried, so a
    retry after a network error cannot register it twice, and creates a
    new key after success or when the entered receipt changes.

#### Withdrawals (`stock_service.py`)

- Linked to part, work order, location, user and time. The location is
  the one chosen, else the user's van, else the part's location, else the
  company's default, so a technician never has to choose. Stock at the
  location is decreased atomically under the part's row lock.
- A withdrawal beyond the location's stock is **not** refused (the
  technician must never be stopped): the location's balance goes below
  zero, the part of the quantity it did not cover is stored as
  `shortfall`, and the balance is flagged (`needs_count`). An approved
  count at that location clears the flag.
- Returns (`POST /workshop/returns`) put unused material back, by default
  into the user's van, else the part's location.
- Withdrawals and returns are never changed or deleted.

#### Locations and the stock ledger (`locations_service.py`, `ledger.py`)

- `stock_locations` form a tree per tenant: warehouse › zone › shelf ›
  bin (a zone is in a warehouse, a shelf in a warehouse or a zone, a bin on
  a shelf). A service van (`vehicle`) is a location of its own with one
  technician (`technician_id`, a user who works on jobs; one active van
  per technician). The trigger `stock_locations_check_parent` enforces
  the tree, a fixed kind and an active parent in the database too.
- Every tenant has one default location (created as "Huvudlager" with the
  tenant, or on first use); a van cannot be the default. A part has an
  optional `default_location_id` (its shelf), shown as `location`.
- Codes (e.g. `14B`, `BIL-3`) are stored in upper case and are unique
  among a tenant's active locations. A location can be archived only when
  it is empty, not flagged and has no active locations in it; it then
  takes no new stock, its history stays and its code can be used again.
- `stock_balances` hold the stock per part and location, with the count
  flag. They change only through the ledger: the trigger
  `stock_balances_guard` refuses any other change.
- `stock_movements` is the ledger: one row per change of a balance
  (`opening_balance`, `receipt`, `withdrawal`, `return`, `transfer_in`,
  `transfer_out`, `count_adjustment`, `stock_count`, `tracking_change`), signed, with the
  lot for a part with batch or serial numbers, the document it comes
  from, the user, the time and the balance after it. The BEFORE INSERT
  trigger `stock_movements_apply` locks the location, refuses an archived
  one, updates the balance and flags it when it goes below zero. Rows are
  never changed or deleted (`stock_movements_append_only`). `sequence`
  orders the ledger; `GET /workshop/stock-movements` pages with
  `before_sequence`.
- A part's `stock_quantity` is the sum of its balances (it may be below
  zero), `needs_count` is true while any balance is flagged, and
  `stock_balances` lists the locations that hold stock or are flagged.
- Transfers (`POST /workshop/transfers`, `Idempotency-Key` as for
  receipts) move stock between two active locations: two ledger rows in
  one transaction. The source may go below zero and is then flagged.

#### Batches, serial numbers and best-before dates (`lots.py`, `lots_service.py`)

- A part's `tracking` is `none`, `batch` or `serial`; with either of the
  last two, `tracks_best_before` makes a date required for every new lot
  received or counted. A part with serial numbers is counted in whole
  units. All of it is optional per part: an untracked part works as
  before.
- `stock_lots` are the part's batches and serial numbers, unique per part
  compared without case (`normalized_number`), with an optional
  `best_before`. The number follows the article number's character rule.
  A known lot keeps its date: a different one is refused (409), a lot
  without one gets the date given.
- `stock_lot_balances` hold the stock per lot and location. The ledger
  trigger requires a lot on every movement of a tracked part (and refuses
  one on an untracked part), keeps the lot balance, flags the location
  when a lot goes below zero, and refuses a serial number twice at one
  location. The guard `stock_lot_balances_guard` refuses any other change.
- Receipts name their lots (`lots`: number, quantity, best-before; they
  must add up to the quantity). Serial numbers are one unit each.
- Withdrawals and transfers may name lots; for batches left out the
  backend picks **first expired first** (FEFO): lots in stock at the
  location by best-before date (no date last), then age. Expired lots
  (`best_before` before today in `WORKSHOP_TIMEZONE`) are never picked
  automatically; any rest is taken from the last lot picked, which then
  goes below zero and is flagged. With no lot to pick the answer is 409
  "Give the batch number"; serial numbers must always be named.
- Returns give back lots from the work order (`lots`, optional when the
  order holds the part from one lot only). The work order's lines list the
  lots on it, net of returns.
- Counts of a tracked part are of one lot at one location
  (`lot_number`, `best_before` for a lot not known yet); the expected
  quantity is the lot's balance. Approval sets the lot balance and is
  refused if it changed, or the part's tracking changed, since the count.
  The location's flag is cleared only when no lot there is below zero.
- `POST /workshop/parts/{id}/tracking` changes the tracking with
  `tracking_change` movements under one `part_tracking_changes` document:
  from none, `lots` names the lots of the stock at every location (they
  must add up to each balance; refused while a balance is below zero or
  flagged); back to none, the lots are merged; batch and serial can only
  be swapped while no lot holds stock.
- `GET /workshop/parts/{id}/lots` (first expired first, with balances per
  location; `include_empty` for old lots), `GET /workshop/stock-lots`
  (`number` to find a scanned batch or serial number in any part,
  `expires_before` for lots in stock expiring by a date) and
  `PATCH /workshop/stock-lots/{id}` to correct a best-before date.
  `GET /workshop/stock-movements` filters on `lot_id`.

#### Reconciliations and review (`reconciliation_service.py`)

- **Count:** a count is for one location (default: the part's location).
  The expected quantity is that location's balance, read under a row lock
  (it may be below zero), and the counted quantity is recorded, with an optional comment and the user who
  registered it (`created_by`). Creating a reconciliation never changes
  stock. Reconciliations registered before `created_by` existed have it set
  to NULL, shown as "Okänd (före spårning)".
- A count is refused (409) while the balance is in an open stock count;
  it is counted there.
- **Review:** a customer admin approves or rejects a pending
  reconciliation. The one who registered the count cannot approve it
  (409); rejecting it is allowed.
  - Approval sets the location's stock to the counted quantity in the same
    transaction (a `count_adjustment` in the ledger) and clears the
    location's flag. It is refused with 409 if the location's stock
    changed after the count.
  - The reviewer (`reviewed_by`) and the review time are recorded for
    approvals as well as rejections.
  - The reconciliation row is locked during review, so it can only be
    reviewed once; a second review returns 409.
  - An approved reconciliation is the audit record of the stock change:
    expected quantity, counted quantity, who registered it, who reviewed it
    and when.

#### Stock counts (inventering) (`stock_count_service.py`)

A stock count is many balances counted by many people, reviewed and
approved as a whole. Status: `counting` -> `review` -> `approved`, back
to `counting` for a recount, or `cancelled` from either open status.

- **Kinds** (`POST /workshop/stock-counts`, `COUNT_STOCK`):
  - `full`: every balance with stock or flagged, in a location and every
    location in it, or everywhere;
  - `rolling`: the same, for the `parts` (default 20, at most 500) whose
    last approved count is oldest, never counted first;
  - `flagged`: only the flagged balances (negative stock, shortfalls).
  - A balance in another open count is left out; with nothing left the
    answer is 409. A tracked part gets one line per lot at the location.
  - `blind`: counters do not see the stock expected, the difference or its
    value. The approver sees them in review, everyone once the count is
    closed.
- **Entries** (`POST /{id}/entries`, up to 500 in one transaction): a
  quantity per line, or per part and location (and lot) found where the
  count had no line, which adds a `found` line. Entries are signed (a
  counter corrects with a negative one), stored per user and time, never
  changed (`stock_count_entries_append_only`), and the entries of the
  line's current round add up to what was counted; the sum may not go
  below zero.
- **Snapshot:** the stock expected is read when a line gets its first
  entry in a round, together with the ledger position (`expected_sequence`).
  Stock taken or received while the count goes on is kept: approval posts
  only `counted - expected` as a `stock_count` movement. Until the count
  is approved or cancelled, each line shows the stock moved since its
  snapshot.
- **Reasons and notes** (`PATCH /{id}/lines/{line_id}`): damaged, expired,
  shrinkage, misplaced, registration error, found, other.
- **Unknown goods** (`POST /{id}/unknowns`): a description, optional code
  and quantity at a location. Before approval each one is linked to a part
  (`/resolve`, which adds it as an entry of the one who found it) or
  dismissed.
- **Review:** expected, counted, difference and its value at purchase
  price per line and in total, who counted what.
  - `POST /{id}/submit` sends it for review once every line is counted.
  - `POST /{id}/recount` (`APPROVE_COUNTS`) sends chosen lines back: a new
    round whose entries alone count, with a new snapshot.
  - `POST /{id}/approve` (`APPROVE_COUNTS`) posts every difference to the
    ledger, clears the count flags of the balances and locks the count
    (`stock_counts_locked` refuses any change to it, its lines, entries or
    unknowns), in one transaction. It is refused (409) for someone who
    counted in it or found goods in it, while an unknown is open or a line
    is uncounted, and for lines whose balance was counted again or
    re-tracked after the snapshot (they must be recounted).
  - `POST /{id}/cancel`: the creator or an approver; nothing changes in
    stock.
- **Interplay:** while a balance is in an open count, a single count of it
  is refused, and the part's tracking cannot change nor the location be
  archived. These checks and the count's own changes take the tenant lock
  `lock_stock_counts` first.
- The audit log records recounts, approvals (lines, adjusted lines and the
  value) and cancellations.

#### Traceability: who did what and when

| Record | Who | When |
|---|---|---|
| Part number (primary or alias) | `created_by`; `retired_by` when retired | `created_at`; `retired_at` |
| Receipt | `user_id` | `created_at` |
| Withdrawal, return | `user_id` (plus the work order and location) | `created_at` |
| Transfer | `user_id` (plus both locations) | `created_at` |
| Batch or serial number | `stock_lots.created_by`; every movement of it in the ledger | `created_at` |
| Tracking change | `part_tracking_changes.user_id`, and the audit log | `created_at` |
| Every stock change | `stock_movements.user_id` (NULL only for opening balances from the migration) | `created_at`, ordered by `sequence` |
| Location created, archived | `created_by`, `archived_by` | `created_at`, `archived_at` |
| Reconciliation, count | `created_by` (NULL for old rows) | `created_at` |
| Reconciliation, review | `reviewed_by` | `reviewed_at` |
| Stock count | `created_by`, `submitted_by`, `approved_by` or `cancelled_by` | the matching `_at` |
| Stock count entry, unknown goods | `user_id`; `resolved_by` for unknowns | `created_at`; `resolved_at` |
| Work session | `work_sessions.user_id` (NULL only for time worked before sessions were recorded) | `started_at`, `ended_at`, `seconds` |
| Travel, call-out, mileage row | `user_id`; removal in the audit log | `created_at` |
| Photo | `user_id`; removal in the audit log | `created_at` |
| Work order completed, invoiced | `completed_by`, `invoiced_by` | `completed_at`, `invoiced_at` |
| Frozen invoice basis | `invoice_bases.created_by` | `created_at` |
| Part price on an order | `work_order_part_prices.set_by`, and the audit log | `set_at` |
| Company prices | `workshop_settings.updated_by`, and the audit log | `updated_at` |
| Customer or machine archived | `archived_by`; every change in the audit log | `archived_at` |

Work orders and parts themselves have no creator field; a part's creator
is the `created_by` of its first primary number.

`GET /workshop/users` returns only id and email of the tenant's users who
appear in these records. The frontend uses it to show who did what to every
workshop role, without the `MANAGE_USERS` permission that `GET /users`
requires.

#### Idempotency keys: a change is made once (`app/core/idempotency.py`)

- Every POST, PUT, PATCH and DELETE of a signed-in user accepts an
  `Idempotency-Key` header (a UUID; anything else gives 422). The app
  sends one with every change, and the same one again when it sends a
  queued change again.
- The key is recorded per user in `idempotency_records` in the same
  transaction as the change, with a hash of the request and, before it is
  sent, the answer. A request sent again with the same key gets the stored
  answer with `Idempotent-Replayed: true` and changes nothing. If the
  change was saved but its answer was not stored, the answer is 409 "The
  change was already saved" (also with `Idempotent-Replayed`), which the
  app treats as delivered.
- The same key for a different request (method, path or JSON body) gives
  409. Photo uploads (multipart) are not compared by body.
- A request that fails leaves no record, so sending it again runs it
  again. Records are kept 30 days. Sign-in and refresh are not recorded.
- Receipts and transfers keep their own required keys with stock-specific
  checks (`handles_own_idempotency`), described above.
- Tested in `tests/test_offline_sync.py`, with real tokens, since the
  check reads the token itself.

#### Endpoints and permissions

| Method | Path | Permission |
|---|---|---|
| GET | every `/workshop/...` list and detail | `VIEW_DATA` |
| PATCH | `/workshop/work-orders/{id}` | `VIEW_DATA`, then checked in the service: description, machine, assignee, priority, planned date, billed hours and hourly rate need `MANAGE_WORK_ORDERS`; the work text needs `MANAGE_WORK_ORDERS` or `WORK_ON_JOBS`, and without `MANAGE_WORK_ORDERS` only on your own or an unassigned job |
| PATCH, PUT | `/workshop/work-orders/{id}/charges/{charge_id}`, `/workshop/work-orders/{id}/parts/{part_id}/price` | `MANAGE_WORK_ORDERS` |
| POST | `/workshop/work-orders/{id}/start`, `/pause`, `/complete` | `WORK_ON_JOBS` |
| POST, DELETE | `/workshop/work-orders/{id}/charges`, `/charges/{charge_id}`, `/photos`, `/photos/{photo_id}` | `WORK_ON_JOBS` or `MANAGE_WORK_ORDERS`, then checked in the service: technicians only on their own or an unassigned job; removing only your own unless office |
| GET | `/workshop/work-orders/{id}/photos/{photo_id}`, `/workshop/machines/{id}/history` | `VIEW_DATA` |
| GET | `/workshop/work-orders/{id}/service-report.pdf`, `/invoice-basis.pdf`, `/workshop/reports/stock-value.{csv,xlsx}`, `/workshop/stock-counts/{id}/report.{csv,xlsx}` | `VIEW_DATA`; the count report shows system stock during a blind count only with `APPROVE_COUNTS` |
| POST | `/workshop/withdrawals`, `/workshop/returns` | `WORK_ON_JOBS` |
| POST | `/workshop/work-orders`, `/workshop/work-orders/{id}/reopen` | `MANAGE_WORK_ORDERS` |
| POST | `/workshop/work-orders/{id}/invoiced` | `INVOICE` |
| POST, PATCH | `/workshop/customers`, `/workshop/machines`, `/{id}`, `/{id}/archive`, `/{id}/restore` | `MANAGE_REGISTRY` |
| PUT | `/workshop/prices` | `INVOICE` |
| GET, PUT, POST | `/workshop/integration/settings`, `/import/{customers,parts}`, `/export/{customers,parts,invoices}`, `/invoices/pending`, `/runs`, `/runs/{id}`, `/runs/{id}/file`, `/runs/{id}/repeat` | `MANAGE_INTEGRATIONS` |
| POST, PATCH | `/workshop/parts`, `/workshop/parts/{id}`, `/aliases`, `/primary-number`, `/numbers/{number_id}/retire`, `/tracking` | `MANAGE_PARTS` |
| PATCH | `/workshop/stock-lots/{id}` | `MANAGE_PARTS` |
| POST | `/workshop/receipts` (requires `Idempotency-Key`) | `RECEIVE_GOODS` |
| POST, PATCH | `/workshop/locations`, `/workshop/locations/{id}`, `/{id}/default`, `/{id}/archive` | `MANAGE_PARTS` |
| POST | `/workshop/transfers` (requires `Idempotency-Key`) | `MOVE_STOCK` |
| POST | `/workshop/reconciliations` | `COUNT_STOCK` |
| POST | `/workshop/reconciliations/{id}/review` | `APPROVE_COUNTS` |
| POST, PATCH | `/workshop/stock-counts`, `/{id}/entries`, `/{id}/lines/{line_id}`, `/{id}/unknowns`, `/{id}/unknowns/{unknown_id}/resolve`, `/{id}/submit` | `COUNT_STOCK` |
| POST | `/workshop/stock-counts/{id}/cancel` | `COUNT_STOCK`, then checked in the service: the creator or someone with `APPROVE_COUNTS` |
| POST | `/workshop/stock-counts/{id}/recount`, `/{id}/approve` | `APPROVE_COUNTS` |

Every writing endpoint also accepts `Idempotency-Key` (above).

`tests/test_roles.py` calls every protected endpoint with every role and
checks that exactly the roles with the permission get past the check.

All workshop endpoints also deny platform administrators and users without
a tenant (403).

#### Feedback for the developer (`app/feedback/`, `frontend/src/feedback/`)

Every signed-in user, every role, can send a problem, an idea or a
question with "Rapportera ett problem" (bottom of the menu, and in the ? help
panel), with an optional screenshot or photo. The app adds the page,
role, version (`__APP_VERSION__`, set in `vite.config.ts`: commit and
build day, or `VITE_APP_VERSION`) and screen size; the browser comes from
the User-Agent header. At most 30 per user and hour (429).

| Method | Path | Who |
|---|---|---|
| POST | `/feedback` (multipart) | everyone signed in |
| GET | `/feedback/mine` | everyone: their own 20 latest, with status and note |
| GET | `/feedback`, `/feedback/count` | `MANAGE_USERS`: a customer administrator their own tenant, a platform administrator every tenant (or `tenant_id`) |
| PATCH | `/feedback/{id}` (status, note) | `MANAGE_USERS`, same scope |
| GET | `/feedback/{id}/image` | the sender, and whoever may read it |

Administrators get the page "Feedback" (`/feedback`) with a count of new
ones in the menu. No e-mail is sent yet (no mail server).

#### Roles

The roles and their permissions are listed once, in `ROLE_PERMISSIONS` in
`backend/app/security/permissions.py`. `frontend/src/shared/roles.ts` mirrors it,
and a frontend test fails if the two differ.

| Role (label) | Workshop | AI assistant (`USE_AI`) | Documents (`MANAGE_KNOWLEDGE`) | Users (`MANAGE_USERS`) |
|---|---|---|---|---|
| `viewer` (Läsare) | Read everything | No | No | No |
| `technician` (Tekniker) | Read; take jobs, run the clock, work text, travel and photos, withdrawals and returns, moving stock (loading their van) | Yes | No | No |
| `warehouse` (Lagermedarbetare) | Read; parts, numbers and locations, receipts, transfers, counts (not their approval), jobs like a technician, withdrawals and returns | Yes | No | No |
| `office` (Kontor) | Read; create, plan (priority, planned day, assignee, description, machine), reopen work orders, adjust the invoice basis, set the company's prices and invoice, correct travel and photos on any job, add, edit and archive customers and machines, receipts, integrations | Yes | No | No |
| `customer_admin` (Administratör) | Everything above, and approving counts | Yes | Yes | Own tenant; creates office, warehouse, technician and viewer users, changes their role, deactivates them and sets new passwords |
| `platform_admin` | Denied | No, see below | No, see below | All tenants |

Only technicians, warehouse workers and administrators can be assigned to a
work order. A role change takes effect on the user's next request, since
the role is read from the database every time.

**Platform administrators cannot currently use the AI assistant or
Documents.** The role has `USE_AI` and `MANAGE_KNOWLEDGE`, but the
conversation and document endpoints also require the user to belong to a
tenant, and a platform administrator has none. They answer 403 with "Du
måste tillhöra en kundmiljö.".

Tenants are created with `POST /tenants` (`MANAGE_TENANTS`, platform admin
only). There is no user interface for creating tenants.

The menu hides pages a role lacks the permission for (`frontend/src/shared/roles.ts`,
`canUseAiAssistant` and `canManageDocuments`, which mirror the permissions in
`backend/app/security/permissions.py`; a test compares them). The menu checks
only permissions, not the tenant requirement, so a platform administrator
still sees "AI-assistent" and "Dokumentation" (and lands on "AI-assistent"
after login) and gets the error above.

### Frontend structure

- Addresses (`src/app/navigation.ts`, tested in `tests/navigation.test.ts`;
  routes in `src/app/AppRoutes.tsx`, React Router). Every page has its
  own address, so a link, a bookmark, a reload and the back button work:

  | Address | Page | Who |
  |---|---|---|
  | `/jobb`, `/jobb/:id` | "Mina jobb", one job | technician, warehouse, customer_admin (WORK_ON_JOBS) |
  | `/arbetsordrar`, `/arbetsordrar/:id`, `/arbetsordrar/ny` | work orders, one order, a new one | office, administrator, viewer |
  | `/kunder`, `/priser` | customers and machines, prices | as above |
  | `/pyramid`, `/pyramid/importera`, `/pyramid/korningar`, `/pyramid/installningar` | Pyramid | `MANAGE_INTEGRATIONS` |
  | `/lager`, `/lager/<tab>` (`uttag`, `arbetsordrar`, `artiklar`, `inleverans`, `flytt`, `platser`, `inventering`, `avstamning`) | the stock pages | every workshop role |
  | `/ai`, `/ai/:id` | AI assistant, one conversation | `USE_AI` |
  | `/dokumentation` | documents | `MANAGE_KNOWLEDGE` |
  | `/anvandare`, `/andringslogg` | users, the audit log | `MANAGE_USERS` |

  `/` goes to the role's start page. An address the role may not open,
  or one that does not exist, shows "Sidan finns inte" with a link to the
  start page; the backend still checks every request. An address opened
  while signed out opens after the sign-in. Each area is loaded the first
  time it is opened (`React.lazy`), and so is the camera scanner. The web
  server answers every unknown path with `index.html` (`try_files` in
  `deploy/Caddyfile`), so deep links work in production.
- The API client (`src/api/client.ts`, tested in
  `tests/apiClient.test.ts`) is the one way the app talks to the API. It
  adds the token, refreshes it once on a 401 and turns errors into
  `ApiError` with the server's Swedish message. GET answers are kept per
  path: two GETs of the same path at the same time share one request, and
  a page opened again shows its last answer at once while it fetches the
  current one. Every successful change marks the whole cache stale and
  makes the open pages fetch again; a GET still in flight from before the
  change is not shared with them, since its answer may predate it. File answers are never kept, and
  signing out empties the cache, so the next user never sees the last
  one's data.
- Loading data, the same in every page (lint enforces most of it):
  - Simple pages read with `useApiQuery(path)` (`src/api/query.ts`), which
    gives `data`, `error`, `loading` and `reload`, and fetches again after
    any change. `OfficePage` (`useOfficeData`) and `MyJobsPage`
    (`useJobData`) build on it.
  - The stock pages and the job view get `apiRequest` (the client's
    `request`, whose identity never changes) as a prop. A first load runs
    inside an effect with a `cancelled` flag set in the cleanup, so a late
    answer for a page that was left is ignored. State is set only in the
    promise callbacks, never directly in the effect body.
  - Loads after a user action (a save, the refresh button) run from the
    event handler.
  - A parent callback used inside an effect is wrapped in
    `useEffectEvent`, so the effect does not restart when the parent
    renders.
- TypeScript is strict (`strict`, `noUncheckedIndexedAccess`,
  `noImplicitOverride`), for the tests too (`tsconfig.test.json`), and
  lint (`oxlint --deny-warnings`) fails on any warning.
- Design system (`src/design/`):
  - `tokens.css` holds every colour, size and spacing as a CSS variable,
    for a light and a dark theme. No other style file names a colour.
    `tests/designTokens.test.ts` checks that every text colour on its
    background reaches WCAG AA contrast (4.5:1; 3:1 for borders of fields
    and for focus rings) in both themes, and that the dark theme sets
    every colour.
  - Gloves: buttons, fields, menu items and tabs are at least 48 px high
    (`--tap`), the main actions of the job 56 to 68 px, and text in fields
    is at least 16 px. Every element has the same thick focus ring.
  - `base.css` (reset, text, fields, a button without a class) and
    `components.css` (page and section headings, cards, notices, buttons:
    `button primary`, `secondary`, `ghost`, `danger`, `big`, `huge`;
    forms, segmented tabs, status pills, tables). Each area keeps only
    its own layouts: `app/app.css`, `shared/jobs.css`,
    `warehouse/warehouse.css`, `ai/ai.css`.
  - The theme follows the device, and the button in the top bar switches
    between automatic, light and dark (`theme.ts`, kept in
    `localStorage`; tested in `tests/theme.test.ts`). It is set before the
    first render, so the page never flashes in the wrong theme.
  - On phones (up to 700 px) the pages are a tab bar at the bottom. With
    more than four pages the fourth tab, "Mer", opens the menu.

### Offline (`frontend/src/offline/`, `frontend/build/serviceWorker.ts`)

The technician's and the warehouse's work goes on without a connection
and is sent when there is one, once.

- **The app starts without a connection.** A production build writes
  `dist/sw.js` (a Vite plugin in `build/serviceWorker.ts`), a service
  worker that pre-caches every built file, the camera scanner included,
  under a cache named after a hash of the files. Page loads go to the
  network first and fall back to the cached `index.html` after 3 s or
  without a connection; built files come from the cache; the API is never
  touched by it. `public/manifest.webmanifest` and the icons in
  `public/icons/` make it installable ("Lägg till på hemskärmen"). The
  worker is registered in production builds only (`src/app/appUpdate.ts`).
  A new release is downloaded in the background; "En ny version av
  Fältkoll är hämtad. Uppdatera" then switches to it and reloads once,
  and the old files stay cached until then.
- **What the phone keeps** (`src/offline/idb.ts`, IndexedDB `faltkoll`):
  every GET answer of the signed-in user (orders, the job details, parts,
  locations, customers, machines, stock counts and the user's own
  profile), for up to 30 days, and the queue of changes. "Mina jobb"
  fetches the details of the user's jobs in the background (at most 30,
  every 5 minutes), so a job opened in a cellar has its details. Without a
  connection a GET gets the answer kept in memory, else the one on the
  phone.
- **The queue** (`src/offline/queue.ts`, `store.ts`). A change that may
  wait is sent with `queue: true` (`src/api/client.ts`): starting,
  pausing and completing a job (with the time the button was pressed),
  the work text (with the text it was based on and when it was written),
  withdrawals and returns, travel rows, photos and counted stock. Without
  a connection, or when the request does not reach the server, it is
  saved with its `Idempotency-Key` and the page shows it at once
  (`projection.ts`) with "Väntar på täckning". Changes that cannot wait
  (the office's work, receipts, transfers, approvals) need a connection
  and say so.
- **Sync.** The queue is sent in order when the network comes back, when
  the app is opened again and every 30 s while something waits. A change
  the server took, or one it already has (409 "already saved"), is
  removed. A refused one (4xx) stops in the list as "ej sparad" with the
  server's reason, to send again or remove; a connection error, 401, 408,
  429 or 5xx stops the round and it is tried again later. Since every
  change keeps its key, sending it again never makes it twice.
- **Conflicts without losing data.** Withdrawals, returns, travel, photos
  and counted stock are separate rows, so changes from several phones are
  added together. Clock presses carry their own times (see Field
  service). For the work text the later edit wins and the other is kept
  as an earlier version.
- **Opening without a connection.** Who is signed in is remembered on the
  device (`localStorage`, cleared by signing out). If the session cannot
  be renewed because there is no connection, the app opens for that user
  from what the device keeps, and the first request that reaches the
  server renews the session from the refresh cookie, or ends it and shows
  the sign-in.
- **Status.** The top bar shows "Offline", how many changes wait and how
  many were refused; a tap lists them per order with "Skicka nu", "Försök
  igen" and "Ta bort". Signing out with waiting changes asks first; the
  changes stay on the phone, tied to the user, and are sent at the next
  sign-in.
- Tested in `tests/offline.test.ts`, `tests/projection.test.ts` and
  `tests/serviceWorker.test.ts`.

### Job flow frontend (`frontend/src/field/`, `frontend/src/office/`)

- Workshop roles land on the work orders after login: "Mina jobb"
  (`MyJobsPage`) for a technician, "Arbetsordrar" (`OfficePage`) for an
  admin or viewer. The admin also has "Mina jobb" in the menu, so one
  account can do everything. The stock pages are under "Lager". On phones the pages
  are a tab bar at the bottom.
- "Mina jobb" groups the technician's jobs: running now, today, upcoming
  (by planned day), without a planned day, free jobs and recently done.
  Within a group the most urgent come first; a planned day that has
  passed shows in red (`myJobs`, `plannedDayText`).
- `JobView` is the work order on site: contact links, machine card with
  history (`MachineHistory`: work, parts and photos of earlier jobs), the
  clock (`JobClock`: "Påbörja", "Pausa", "Fortsätt" and the list of work
  sessions; opening a job does not start it), parts (`PartAdder`), work
  text with autosave and dictation, travel (`JobCharges`), photos
  (`JobPhotos`: the phone's camera through a file input, kind and
  caption; photos are fetched with the login and shown full size on a
  tap) and "Klar". For the office it adds priority, planned day, the
  assignee, "Ändra uppdrag eller maskin" (`OrderEditor`), and on a
  completed job the billing queue (`BillingPanel`): every row of the
  invoice basis with a pencil to adjust hours and the order's rate, a
  travel row's quantity and price, or a part's price on the order; net,
  VAT and the total; "Kopiera underlag", "Fakturaunderlag (PDF)",
  "Markera fakturerad" (disabled while a row has no price) and "Öppna
  igen". The work text is edited with an explicit "Spara text" there,
  since each change is logged. An invoiced job shows the frozen basis.
  Every job ends with "Servicerapport (PDF)", for every role.
- "Arbetsordrar" has the tabs "Översikt", "Ny arbetsorder", "Kunder och
  maskiner" (`RegistryPanel`: add, edit, archive and restore customers
  with their own rate, discount and terms, and machine cards; archived
  ones behind "Visa arkiverade") and "Priser" (`PricesPanel`; editable
  with `INVOICE`), and with `MANAGE_INTEGRATIONS` "Pyramid" (`ErpPanel`,
  texts and the settings form in `erpLogic.ts`): the invoiced orders
  waiting for a file and the register exports, the import with its trial
  run, the runs with their files, and the settings. Archived machines and
  machines of archived customers are not offered for new orders
  (`activeMachines`).
- Parts on site (`PartAdder`): scan with the camera (`BarcodeScanner`,
  loaded on first use, with a torch button where the camera has one),
  a hand or Bluetooth scanner (it types like a keyboard; a fast burst
  ending in Enter outside a text field is taken as a code,
  `scannerInput.ts`), type a code or search. A found code gives a short
  high beep and buzz, an unknown one a low double beep and double buzz
  (`scanFeedback.ts`). "Ta material från" picks the location; the default is the technician's van, else
  the part's shelf.
- Batches and serial numbers in the job flow: batches are taken first
  expired first without a question. Serial numbers are asked for
  (`LotPrompt`: those in the van are one tap each, any other is typed or
  scanned), and a batch is asked for only when the backend answers that
  none can be picked. A scanned GS1 code (GTIN with batch, serial number,
  date or count) finds the part by its GTIN and names the lot. The lines
  show the lots on the order; the minus button returns them.
- Pure helpers in `jobLogic.ts`, `billingLogic.ts` (amounts, percentages
  and hours typed the Swedish way, what an adjustment sends, the basis as
  text) and `registryLogic.ts` (customer and machine forms), tested in
  `tests/jobs.test.ts`, `tests/billing.test.ts` and
  `tests/registry.test.ts`.

### Workshop frontend (`frontend/src/warehouse/`)

- `WarehousePage` ("Lager" in the menu, `/lager/<tab>`) with the tabs Översikt,
  Materialuttag, Arbetsordrar, Artiklar, Inleverans, Flytt, Platser,
  Inventering and Avstämning. Forms are shown only to roles that may use them; the lists
  are shown to every workshop role.
- `OverviewTab`: counters and short lists for open work orders, parts
  below their minimum level (`min_level` on the part card) or at or below
  zero, locations flagged for a count, pending reconciliations, stock
  counts waiting for approval and the latest withdrawals, and the stock
  value list as CSV or Excel. A stock count has "Rapport (CSV)" and
  "Rapport (Excel)" in its header.
- Files (`download.ts`, tested in `tests/download.test.ts`, and
  `DownloadButton`): `apiRequest` returns a PDF, CSV, Excel or image
  response as a `File` named by its `Content-Disposition` (never a path);
  `DownloadButton` fetches it with the session, saves it and shows why
  when it could not. The API exposes `Content-Disposition` to the
  development origin through CORS.
- Locations (`locations.ts`, pure helpers mirroring the backend's
  defaults, tested in `tests/locations.test.ts`):
  - `LocationsTab` ("Platser") shows the tree with the vans, what each
    location holds and its ledger (`StockHistory`); parts managers create,
    change, archive and pick the default there.
  - `TransfersTab` ("Flytt") moves stock between locations; loading one's
    own van is the default target.
  - `LocationSelect` is the location field in withdrawals, receipts,
    counts and the part card, with the part's stock at each location.
    The field is filled in with the backend's default when the part is
    chosen, so nothing extra has to be picked.
  - The part card shows the part's location, its stock per location and
    its ledger.
- In the job flow (`JobView`), material is taken from the technician's
  van without any choice; the search hits show the stock in the van.
- `PartPicker` searches current numbers, aliases and names.
  - Enter selects only an unambiguous active match.
  - Retired numbers are shown as history and can never be selected.
  - Enter never auto-selects when the query exactly matches a retired
    number, even if the part also matches an active number.
- `PartNumbersPanel` shows the history with who changed what, adds and
  retires aliases and changes the primary number. Retiring an alias and
  changing the primary number ask for confirmation first.
- `WithdrawalsTab` and `ReceiptsTab` confirm a registration with the new
  stock at the location, and list every registration with its location
  and who made it. A receipt can go straight onto an open work order.
- Batches and serial numbers (`lots.ts` and `gs1.ts`, pure and tested in
  `tests/lots.test.ts`):
  - `LotFields` is the batch or serial number part of the receipt,
    withdrawal, transfer and count forms; `lotRequest` turns it into the
    request. Withdrawals and transfers default to first expired first and
    preview what will be taken; serial numbers are ticked or typed, and
    their count is the quantity.
  - `usePartLots` loads a part's lots (`LotLoaderContext` from
    `WarehousePage`) and loads them again whenever the part is reloaded.
  - `PartLotsSection` on the part card lists the lots per location with
    expiry badges, corrects a date, and changes the tracking
    (`trackingRequest` checks that the lots add up per location).
  - The overview lists lots in stock that expire within 30 days or have
    expired; the parts list marks tracked parts and their earliest date.
  - `PartPicker` reads a scanned GS1 code: it selects the part by its
    GTIN and fills in the batch, serial number, date and quantity.
- `ReconciliationsTab` lists pending, approved and rejected counts with
  "Registrerad av" and "Granskad av". It asks for confirmation before a
  review is sent, stating the new stock and the difference for an
  approval. Approval is disabled when the stock at the counted location
  has changed since the count (the backend would refuse it), and for the
  one who registered the count; rejection is still possible.
- Stock counts (`stockCounts.ts`, pure and tested in
  `tests/stockCounts.test.ts`):
  - `StockCountsTab` ("Inventering") starts a count (kind, name, location,
    number of parts for a rolling count, blind) and lists the counts.
  - `StockCountView` shows one count. While counting
    (`StockCountCounting`), the counter picks a location and gets a row per
    line there with -, a field and +, "0 här", and a save bar that sends
    every changed row at once; parts found elsewhere and unknown goods are
    added below. `StockCountLines` is the review table with filters,
    reasons, notes and lines to recount; `StockCountUnknowns` links or
    dismisses unknown goods.
  - Approval and cancellation ask for confirmation; approval states the
    number of adjusted lines and the value, and is disabled with the
    reason when the backend would refuse it.
- Users are shown as "Du" (the logged-in user), by email when known
  (`userLabel` with the user directory from `GET /workshop/users`), or as
  "Okänd användare"; after "av" as "dig" (`byUserLabel`).

## 4. Database and migrations

The schema is built by migrations only. The chain has a single head,
`558f30400d5f`:

```text
<base> -> 0f1501a3b94c  create tenants and users
       -> d92cfda30ac9  add tenant foreign key to users
       -> f38ae5cef56d  add conversations and messages
       -> 8d610350f16d  add knowledge documents
       -> 61d2ab9fe936  add knowledge chunks
       -> eb3682d869d8  add workshop models
       -> c4a7e1d9b2f3  workshop integrity constraints and reconciliation review
       -> d81f3a6c5e20  drop redundant single-column workshop foreign keys
       -> a7c3e5f1b2d4  add part_numbers
       -> b5e2d8c4f1a9  add reconciliations.created_by
       -> c8f3a6d2e7b1  add stock_receipts
       -> e4b7c2a9d1f6  add technician job flow
       -> 1c6e0b7d4a52  drop duplicate users tenant foreign key
       -> 2d7a9c41e8b3  add refresh tokens and login attempts
       -> 6b3e0f2c9a71  add audit log and user role check
       -> 8c1d5a7e3f20  add part register fields, barcodes and decimal quantities
       -> a3c9e5f17b42  add stock locations, balances per location, transfers and the stock ledger
       -> b6f1d3a8c2e9  add stock lots: batches, serial numbers and best-before dates
       -> d4e8a2c6f1b3  add stock counts
       -> e5c3a9d7b1f4  add field service: work sessions, travel, photos, priority, planned date
       -> f2b8d4c6a1e3  add office billing: prices, customer terms, archiving, frozen invoice bases
       -> a6d1f3b8c2e9  add ERP integration: customer numbers, settings, runs
       -> c7e2a9f4b1d8  add offline sync: idempotency keys, concurrent work texts
       -> d3f8b1a6e4c2  add feedback for the developer
       -> e9a4c1f7b2d5  add assistant proposals
       -> dda550f4fb15  add purchasing: suppliers, purchase orders
       -> a43507b2f531  add van levels and planned parts
       -> 558f30400d5f  add contact requests from the website (head)
```

- `0f1501a3b94c` creates `tenants` and `users`, which the removed
  `create_tables.py` script used to create. Databases created that way are
  already past it, so Alembic never runs it there. A database that has the
  two tables but no `alembic_version` table at all (create_tables.py was
  run, migrations never were) is marked with
  `alembic stamp 0f1501a3b94c` before `alembic upgrade head`.
- `1c6e0b7d4a52` drops the unnamed duplicate foreign key
  `users_tenant_id_fkey` that create_tables.py left next to
  `fk_users_tenant_id_tenants`. On a database built by migrations it does
  not exist. Afterwards both kinds of database have the same schema
  (verified with `pg_dump --schema-only`). Its downgrade changes nothing.
- Every migration has a working downgrade. CI and the test suite run
  `alembic downgrade base` and `alembic upgrade head` again on every change
  (`tests/test_migrations.py`).
- `a7c3e5f1b2d4` has a preflight check. It aborts without changes if
  existing part numbers are blank, untrimmed, contain forbidden characters,
  or collide after normalization within a tenant. It runs in one
  transaction.
- **Downgrading `a7c3e5f1b2d4` permanently deletes all number history and
  aliases.** Do not run it once the feature is in use.
- `b5e2d8c4f1a9` adds a nullable `created_by` column and does not change
  existing rows. Its preflight aborts if the column already exists.
  **Downgrading it permanently deletes who registered each
  reconciliation.**
- `c8f3a6d2e7b1` adds the `stock_receipts` table and does not change
  existing tables. Its preflight aborts if the table already exists.
  **Downgrading it permanently deletes every receipt**; the stock they
  added remains but can no longer be traced.
- `e4b7c2a9d1f6` adds `customers`, `machines` and `part_returns`, new
  work order columns (machine, assignee, clock, work text, completion and
  invoicing), part price, shelf and `needs_count`, withdrawal `shortfall`,
  and an optional work order on receipts. Its preflight aborts if the
  tables or `work_orders.machine_id` already exist or if a work order has
  an unknown status. **Downgrading it permanently deletes customers,
  machines, returns, clocks, work texts and prices.**
- `2d7a9c41e8b3` adds `refresh_tokens` (with `replaced_by_id`, the token
  that replaced it) and `login_attempts`, and does not change existing
  tables. Its preflight aborts if either table already
  exists. **Downgrading it signs every user out** and deletes the login
  history used for throttling.
- `6b3e0f2c9a71` adds `audit_log` with its append-only trigger and the
  CHECK `ck_users_role`. Its preflight aborts if `audit_log` exists or a
  user has a role outside the six. **Downgrading it permanently deletes
  the audit log.**
- `8c1d5a7e3f20` adds unit, `whole_units`, purchase price, minimum level
  and image file to `parts`, the `part_barcodes` table, and turns every
  quantity column into `numeric(12, 3)` (whole numbers are kept exactly).
  Its preflight aborts if `part_barcodes` exists. **Its downgrade refuses
  while any quantity has decimals**; otherwise it **permanently deletes
  barcodes, units, purchase prices and minimum levels** (image files stay
  on disk).
- `a3c9e5f17b42` adds `stock_locations`, `stock_balances`,
  `stock_transfers` and `stock_movements` with their triggers, and moves
  the stock: per tenant a default warehouse "Huvudlager", a shelf per
  distinct `parts.location` text (trimmed, upper case) that becomes the
  part's location, an opening balance per part with stock, the count
  flags, and the location of every existing withdrawal, return, receipt
  and count. Then `parts.stock_quantity`, `location` and `needs_count` are
  dropped. Its preflight aborts if `stock_locations` exists or a location
  text is longer than 30 characters. **Its downgrade refuses while a
  part's total stock or a count's expected quantity is below zero**;
  otherwise it puts the total back on the part (the location becomes the
  code of the part's location) and **permanently deletes locations, vans,
  transfers and the ledger**.
- `b6f1d3a8c2e9` adds `tracking` and `tracks_best_before` to `parts`
  (every existing part gets `none`), `stock_lots`, `stock_lot_balances`,
  `part_tracking_changes`, the lot on ledger rows and counts, and the new
  ledger trigger. Existing stock is not changed. Its preflight aborts if
  `stock_lots` exists. **Its downgrade refuses while a count of a lot is
  pending**; otherwise it restores the old trigger, removes the
  tracking-change rows (they add up to zero per location, so no balance
  changes) and **permanently deletes every batch, serial number,
  best-before date and tracking setting**. Balances per location stay.
- `d4e8a2c6f1b3` adds `stock_counts`, `stock_count_lines`,
  `stock_count_entries` and `stock_count_unknowns` with their triggers,
  the movement kind `stock_count` and `stock_movements.stock_count_id`.
  Existing data is not changed. Its preflight aborts if `stock_counts`
  exists. **Its downgrade refuses while a stock count is counting or in
  review**; otherwise every adjusted line of an approved count becomes an
  approved reconciliation (expected and counted quantity, who counted and who
  approved it), its movements become `count_adjustment` rows of those
  reconciliations, so the ledger and every balance stay as they are, and
  **the counts, their entries, rounds, reasons and unknown goods are
  permanently deleted**.
- `e5c3a9d7b1f4` adds `work_sessions`, `work_order_charges` and
  `work_order_photos`, and `priority` (existing orders get `normal`) and
  `planned_date` on `work_orders`. It moves the clock into sessions: the
  time already worked on an order becomes one session without user or
  start, and a running clock becomes a running session of the order's
  assignee; then `timer_started_at` and `worked_seconds` are dropped. Its
  preflight aborts if `work_sessions` exists, a running clock has no
  assignee, or one user has clocks running on more than one order. Its
  downgrade puts the time worked back on the order (the sum of the
  finished sessions, and the start of a running one) and **permanently
  deletes who worked when, travel, call-outs, mileage, the photo records,
  priorities and planned days** (photo files stay on disk).
- `f2b8d4c6a1e3` adds `workshop_settings` (the company's prices),
  `work_order_part_prices`, `invoice_bases` and `invoice_basis_lines`
  (with the trigger `invoice_bases_frozen` that refuses UPDATE and
  DELETE), the customer fields e-mail, organisation number, hourly rate,
  parts discount (0 for existing customers) and terms, `archived_at` and
  `archived_by` on customers and machines, `hourly_rate` on work orders
  and `unit_price` on travel rows. Existing data is not changed; orders
  invoiced before it have no frozen basis. Its preflight aborts if
  `workshop_settings` exists. Its downgrade **permanently deletes the
  companies' prices, the customers' e-mail, organisation numbers, rates,
  discounts and terms, the archive marks, every price adjustment and
  every frozen invoice basis**; the work orders, hours and statuses stay.
- `a6d1f3b8c2e9` adds `customer_number` to customers (with the computed
  `customer_number_key`, unique per tenant among customers that have a
  number), `integration_settings`, `integration_runs` (with the exported
  files) and `integration_run_orders` (which orders a file took).
  Existing customers get no number. Its preflight aborts if
  `integration_settings` or `customers.customer_number` exists. Its
  downgrade **permanently deletes the customer numbers, the Pyramid
  settings and every run with its files**, so the record of which orders
  were exported is gone too.
- `c7e2a9f4b1d8` adds `idempotency_records` (one row per user and key,
  with the request hash and the stored answer), `work_order_text_versions`
  (texts that lost to a concurrent edit, in the order's tenant) and
  `work_text_edited_at` / `work_text_edited_by` on work orders. Existing
  orders get no time or author; any later edit wins over them. Its
  preflight aborts if either table or the column exists. Its downgrade
  **permanently deletes the recorded keys (a change sent again after the
  downgrade is made again), every kept text version and who wrote each
  work text when**; the texts themselves stay.
- `d3f8b1a6e4c2` adds `feedback` (what users send with "Skicka
  feedback": kind, text, page, role, app version, browser, screen size,
  an optional WebP picture under `STORAGE_DIR/feedback/<tenant>/`, and
  status new/done with who handled it and a note to the sender).
  Existing tables are not changed. Its preflight aborts if the table
  exists. Its downgrade **permanently deletes all feedback** (picture
  files stay on disk).
- `e9a4c1f7b2d5` adds `assistant_proposals` (actions the assistant
  prepared and their status). Its downgrade **permanently deletes every
  proposal**; what an executed proposal created stays.
- `dda550f4fb15` adds `suppliers`, `purchase_orders` (numbered per
  company; draft, ordered, received or cancelled) and
  `purchase_order_lines`, and nullable columns `parts.max_level`,
  `supplier_id`, `supplier_article_number`, `lead_time_days` and
  `stock_receipts.purchase_order_line_id`. Its preflight aborts if
  `suppliers` exists. Its downgrade **permanently deletes all suppliers
  and purchase orders and the parts' supplier, maximum level and lead
  time**; receipts stay, without the link to the order line.
- `a43507b2f531` adds `location_part_levels` (what a location, typically
  a service van, should carry: min and max per part) and
  `work_order_planned_parts` (parts the office plans on a job, for the
  pick list). Existing tables are not changed. Its preflight aborts if
  `location_part_levels` exists. Its downgrade **permanently deletes every
  van level and planned part**; stock and transfers are not touched.
- `558f30400d5f` adds `contact_requests` (forms sent from the public
  website to `POST /public/requests`, read by the platform
  administrator; not tenant data, the IP address is cleared after a
  day). Its preflight aborts if the table exists. Its downgrade
  **permanently deletes every request from the website**.
- After `alembic upgrade head`, `alembic check` reports no differences
  between the migrations and the models.

## 5. Local development

### 5.1 Requirements

- Python 3.13, PostgreSQL 17, Node.js 22 (the versions CI uses).
- The DejaVu fonts for the PDFs (`fonts-dejavu-core` on Debian and
  Ubuntu). Elsewhere, point `PDF_FONT_DIR` at a folder with
  `DejaVuSans.ttf` and `DejaVuSans-Bold.ttf`; without them the PDFs fall
  back to Helvetica outside production.
- Ollama with `llama3.1:8b` and `nomic-embed-text`, only for the AI features
  and for the tests marked `ollama`.

### 5.2 Backend

```sh
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
```

`backend/.env` is optional for local development. `app/core/config.py` has
development defaults: `DATABASE_URL` points to `ai_platform` and
`TEST_DATABASE_URL` to `ai_platform_test` on localhost, and
`JWT_SECRET_KEY` is a development-only key. Create `backend/.env` (never
committed) only if you need other values. The defaults are not suitable
for production, where at least `JWT_SECRET_KEY` and the database
connection must be set to your own values.

Then create separate databases for development and test, for example
`ai_platform` and `ai_platform_test`.

New, empty database. Check `DATABASE_URL` first:

```sh
alembic upgrade head
```

Existing database: run only `alembic upgrade head`, after taking a backup.

Start the server:

```sh
uvicorn app.main:app --reload
```

For a database with a demo company and users, see
`create_demo_data.py` and `docs/demo-guide.md`.

### 5.3 Frontend

```sh
cd frontend
npm ci
npm run dev
```

### 5.4 Checks before every commit

Backend, against a dedicated test database:

```sh
cd backend && ruff check . && pytest -m "not ollama"
```

- `pytest.ini` turns every warning into an error, so the suite stays at
  zero warnings. Use a `JWT_SECRET_KEY` of at least 32 bytes locally;
  PyJWT warns about shorter keys.

- Without `-m`, the two tests that call a real Ollama server also run.
- The tests drop every table in `TEST_DATABASE_URL`, build the schema
  once with `alembic upgrade head`, and empty all tables after each test,
  so it must never point to a database with data you want to keep.
- The test suite refuses to run unless the database name in
  `TEST_DATABASE_URL` ends with `_test` and differs from `DATABASE_URL`
  (`tests/db_guard.py`).

Frontend:

```sh
cd frontend && npm run lint && npm test && npm run build
```

End-to-end, against a database whose name ends in `_e2e` (it is emptied
and filled with the demo company each run; see `frontend/e2e/README.md`):

```sh
cd frontend && E2E_DATABASE_URL=postgresql+psycopg://.../faltkoll_e2e npm run e2e
```

Baseline on 2026-12-06 (branch `docs/produktion`):

- Backend: ruff passes; 1087 tests pass with `-m "not ollama"`.
- Frontend: type check and build pass. Lint has no warnings, and
  `npm run lint` (`oxlint --deny-warnings`) fails on any warning, locally
  and in CI. All 339 logic tests pass.
- End-to-end: all 6 Playwright tests pass.

### 5.5 CI

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request and
on pushes to `main`:

- **Backend**, on Python 3.13 with a throwaway PostgreSQL 17:
  1. `ruff check .`;
  2. `alembic upgrade head` on an empty database, `alembic downgrade base`,
     `alembic upgrade head` again;
  3. `alembic check`;
  4. `pytest -m "not ollama"` (warnings fail the run).
- **Frontend**, on Node 22: `npm ci`, lint (any warning fails the run), test and build.
- **End-to-end**, Playwright with Chromium against the production build
  (served with `/api` on the same origin, as behind Caddy), the real
  backend and a fresh demo database: the technician's job to invoice, a
  stock count with approval, and work without a connection with the
  replay of lost answers (`frontend/e2e/`). Screenshots of a failure are
  kept as the "playwright-report" artifact.
- **Docker stack**, with `SITE_DOMAIN=localhost` (Caddy's own
  certificate): builds both images, starts the stack, runs
  `deploy/smoke-test.sh` with a new tenant and login through HTTPS (and a
  service report PDF drawn with the DejaVu fonts and the stock value list
  in Excel), makes a backup, adds data, restores the backup and checks the
  data is gone.

A pull request must be green in CI before it is merged. This is a
mandatory project rule.

GitHub does not enforce it at the moment: on the current plan (GitHub Free,
private repository) branch protection and rulesets are not available, so
GitHub blocks neither a merge with failing or missing checks nor a direct
push to `main`. Following the rule is therefore the responsibility of
whoever merges:

- check that every CI job on the pull request has passed before merging;
- never push directly to `main`.

## 6. Known limitations

1. **Part search runs in the browser.**
   - `GET /workshop/parts` returns every part with its aliases and history,
     which does not scale to tens of thousands of parts.
   - The withdrawal, receipt, reconciliation and work order lists also use
     this full list (`partsById`) to show part numbers and names.
   - A stock count is loaded with all its lines and entries in one
     response (`GET /workshop/stock-counts/{id}`). A count of thousands of
     balances works but is slow on a phone; count a large warehouse zone
     by zone.
2. **Tenants and the first platform administrator are created from the
   command line** (`python -m app.manage`, see `docs/drift.md`); there is
   no user interface for it.
3. **No component tests** for the React views, only logic tests for the
   helper modules.
4. **Uppercasing differs between JavaScript and PostgreSQL** for about 100
   Unicode characters, plus 24 outside the BMP. The backend is
   authoritative and returns 409. The frontend only mirrors the comparison
   for search.
5. **The "changed concurrently" case** for number changes is protected by
   row locks, but it could not be triggered through the API in tests.
6. **Layout:** on screens up to 700 px the sidebar starts closed and
   covers the content while open; wide tables (the stock lists, the audit
   log) scroll horizontally inside their own area rather than turning
   into cards.
7. **The Ollama tests do not run in CI**, since CI has no Ollama server.
8. **A wrong receipt cannot be corrected as such.** Receipts and
   withdrawals are never changed or deleted. Unused material goes back with
   a return that refers to the work order, but a wrong receipt can only be
   corrected with a reconciliation or a stock count, which do not refer to
   the original record. A reversal is an open product decision (see
   `DEVELOPMENT_ROADMAP.md`).
9. **Opening balances from the move to locations have no user.** Stock
   that existed before `a3c9e5f17b42` is one `opening_balance` row per
   part without a user; everything after it is recorded with its user.
10. **Batches and serial numbers: two checks are left to the backend or
   to real scanners.**
   - The parts list holds balances per location, not per lot, so the
     approve button of a count of one lot is not disabled when the lot's
     balance has changed since; the backend refuses the approval (409).
   - GS1 codes are tested as typed or sent by a hand scanner (with the
     `]C1`/`]d2` prefix, the GS separator or the bracketed form). What the
     camera reader returns for GS1 DataMatrix and GS1-128 depends on the
     device and has not been tested on real packages.
11. **AI does not use workshop data.** The AI assistant answers from
   uploaded PDF documents only.
12. **Pyramid works with files.**
   - The office moves the files between the systems; the API adapter is
     added when Pyramid's API credentials exist.
   - The default column names are a starting point; the real layout is
     set under "Inställningar" once Pyramid's import format is known.
   - One column per field; a value cannot be split over columns or built
     from several.
   - Stock balances are not imported or exported; Fältkoll keeps its own.
   - An empty cell never clears a value; a value is removed in Fältkoll.
   - A mapped column that is missing from the file stops the import, so a
     misspelt name is never silently ignored.
   - CSV in Windows-1252 or ISO-8859-1 writes characters the encoding
     lacks (such as Ł) as "?".
15. **Documents.**
   - The stock value list values stock at today's purchase and sales
     prices; there is no value at an earlier date and no average or FIFO
     cost.
   - The PDFs carry the company name only, no logo, address or
     organisation number of the company itself.
   - Files are downloaded; the app does not e-mail them.
13. **Scanner and camera features depend on the device.**
   - The torch button appears only where the browser exposes the camera's
     torch (Chrome on Android does; Safari on iPhone does not).
   - Vibration works where the browser supports it (not on iPhone); the
     beep plays only after the user has tapped or typed on the page, as
     browsers require.
   - A hand scanner is recognised by its speed (keys at most 60 ms apart,
     ending with Enter). One set to type slowly, or without Enter, is not
     recognised outside the code field; typing into the field still works.
14. **Offline has limits.**
   - Signing in needs a connection. On a device where someone signed in
     and did not sign out, the app opens for them without a connection,
     with what the device keeps (up to 30 days old). Their changes are
     sent once the refresh cookie renews the session; if it has expired,
     they sign in again and the changes are sent then.
   - Photos already on the server and PDFs are not kept on the phone;
     a photo taken offline is shown from the phone until it is sent.
   - Only the jobs the phone has fetched (the user's own, at most 30) and
     the counts that were opened are available offline.
   - When a job is started offline while another job's clock runs, the
     other job shows as paused in the list, but its own page shows the
     server's state until the sync.
   - The office's work, receipts, transfers and approvals need a
     connection.

## 7. Development rules

- Preserve the existing architecture. Never rewrite large parts of the
  application unnecessarily.
- Never remove working functionality or permission rules without approval.
- Maintain strict tenant isolation:
  - filter every query on tenant;
  - keep the composite foreign keys.
- Never commit secrets, `.env` files, customer documents or customer data.
- Never expose customer documents publicly. `storage/` is git-ignored.
- Keep local AI processing available. Never send restricted customer data
  to cloud AI without explicit authorization.
- Require human approval for critical machine actions.
- Ask before changing the database schema. Every migration must:
  - have a preflight check;
  - be transactional;
  - be tested on a copy before it runs against a real database.
- Before migrating a database with data that must be kept:
  - take a backup;
  - check `DATABASE_URL` before every Alembic command.

## 8. Git workflow

- Never change `main` directly. Work on a dedicated branch from the current
  `main`, one branch per area, for example `docs/...`, `fix/...`,
  `feature/...` or `ci/...`.
- Make small, focused changes. Inspect existing code before changing it,
  and explain larger changes before implementing them.
- Add files explicitly. Do not use `git add .` or `git add -A`.
- Run the checks in 5.4 before committing.
- Open a pull request against `main`.
  - Pull requests are never merged automatically, only after review and
    explicit approval.
  - Use a regular merge, so the reviewed history is kept.
- Do not delete feature branches without approval.
- Do not commit a nested clone of the repository if one exists in the
  working directory.

## 9. Rules for AI coding assistants

- Read this guide and the relevant code before proposing changes.
- Report your understanding and a plan, and wait for approval before
  changing code.
- Do not commit or push before the change has been reviewed and approved.
- Report results faithfully: test failures with their output, and skipped
  steps as skipped.
- Never put customer insights or customer data in the repository, in
  commits or in pull requests.
- Never change the database schema without explicit approval.

## 10. Definition of done

1. The implementation is finished, with tests for new functionality.
2. Relevant tests, lint and build pass.
3. Existing functionality still works.
4. Tenant isolation and permissions have been considered.
5. Error handling is implemented.
6. Documentation is updated when needed.
7. The change has been reviewed and merged through a pull request.
