# End-to-end tests (Playwright)

The production build of the app, served as in production (the API under
`/api` on the same origin), against the real backend and a fresh demo
database. They run in CI (`.github/workflows/ci.yml`, job "End-to-end").

| File | What it checks |
|---|---|
| `1-technician-billing.spec.ts` | The technician starts order 1001 on a phone, adds a part by its EAN, travel and the work text, and presses Klar. The office bills 1.5 h, downloads the invoice basis PDF and marks the order invoiced. |
| `2-stock-count.spec.ts` | The warehouse worker counts zone A on a phone and sends it for review; the administrator approves it. |
| `3-offline.spec.ts` | The app opens without a connection after it was closed; a job is started and gets a part, travel, a photo and text offline; all of it reaches the server once. A travel row whose answer is lost is sent again with the same key and answered from the server's record, not made twice. Two texts written at the same time: the later one wins and the other is kept as an earlier version. |
| `4-personas-and-roles.spec.ts` | Every demo role (admin, office, warehouse, technician, reader) lands on its start page with only its own menu items, on a computer and on a phone (390×844, no sideways scroll, finger-sized tabs). Beginner mistakes: a wrong password gives a Swedish message, an address the role lacks gives "Sidan finns inte". The server refuses what a role may not do even outside the app. The office fills in the seller's details and gets the invoice basis PDF. No page logs an error. |
| `5-search-and-registry.spec.ts` | The technician finds a job on "Mina jobb" by the model, part of the MK number or both ("r450", "0877", "scania 0877"). The office has customers (/kunder) and machine cards (/maskiner) on separate pages, searches both, goes from a customer to their machines, and picks a machine for a new order by typing the model. |
| `6-email.spec.ts` | The office opens an order, "Skicka med e-post" suggests the technician or the customer depending on the document, a wrong address is caught, and the job sheet is sent (logged only: no mail server in the test) and in the audit log. |
| `7-setup-import.spec.ts` | Lägg upp lagret: the warehouse reads in a CSV stock list (columns suggested from the headers, one bad price stops the whole file, then two new articles with opening balances), and the office reads in a machine list whose owner is created as a new customer. |
| `8-schedule.spec.ts` | Schema: the office opens the week, taps an unplanned job, gives it to Sara on a day of the week shown, sees it in her cell, and mails the day's job sheets to the technicians (logged only) and in the audit log. |

Each test checks the result through the API as well as on screen.

## Running them

Needs PostgreSQL, the backend's Python packages (`pip install -r
backend/requirements.txt`), `npm ci` in `frontend/` and Chromium for
Playwright (`npx playwright install chromium`).

```sh
createdb faltkoll_e2e
export E2E_DATABASE_URL=postgresql+psycopg://postgres:postgres@localhost:5432/faltkoll_e2e
cd frontend
npm run e2e
```

- `E2E_DATABASE_URL` must name a database whose name ends in `_e2e`:
  `e2e/start-backend.sh` drops everything in it, builds it with the
  migrations and fills it with `create_demo_data.py`, every run.
- Ports 8000 (backend) and 4173 (app) must be free.
- The tests run one at a time in file order, since they share the demo
  company.
- On failure the screenshots are in `test-results/`, and in CI in the
  "playwright-report" artifact.
