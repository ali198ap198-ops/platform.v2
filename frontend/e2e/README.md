# End-to-end tests (Playwright)

The production build of the app, served as in production (the API under
`/api` on the same origin), against the real backend and a fresh demo
database. They run in CI (`.github/workflows/ci.yml`, job "End-to-end").

| File | What it checks |
|---|---|
| `1-technician-billing.spec.ts` | The technician starts order 1001 on a phone, adds a part by its EAN, travel and the work text, sees no prices, checks the summary and sends the job. The office cannot invoice it unapproved, asks for a completion, and the technician sends it again. The office then bills 1.5 h, approves, downloads the invoice basis PDF, marks the order invoiced and confirms the amount. |
| `2-stock-count.spec.ts` | The warehouse worker counts zone A on a phone and sends it for review; the administrator approves it. |
| `3-offline.spec.ts` | The app opens without a connection after it was closed; a job is started and gets a part, travel, a photo and text offline; all of it reaches the server once. A travel row whose answer is lost is sent again with the same key and answered from the server's record, not made twice. Two texts written at the same time: the later one wins and the other is kept as an earlier version. |
| `4-personas-and-roles.spec.ts` | Every demo role (admin, office, warehouse, technician, reader) lands on its start page with only its own menu items, on a computer and on a phone (390×844, no sideways scroll, finger-sized tabs). Beginner mistakes: a wrong password gives a Swedish message, an address the role lacks gives "Sidan finns inte". The server refuses what a role may not do even outside the app. The administrator fills in the seller's details and the prices and gets the invoice basis PDF. No page logs an error. |
| `5-search-and-registry.spec.ts` | The technician finds a job on "Mina jobb" by the model, part of the MK number or both ("r450", "0877", "scania 0877"). The office has customers (/kunder) and machine cards (/maskiner) on separate pages, searches both, goes from a customer to their machines, and picks a machine for a new order by typing the model. |
| `6-email.spec.ts` | The office opens an order, "Skicka med e-post" suggests the technician or the customer depending on the document, a wrong address is caught, and the job sheet is sent (logged only: no mail server in the test) and in the audit log. |
| `7-setup-import.spec.ts` | Import och integrationer: the warehouse reads in a CSV stock list (columns suggested from the headers, one bad price stops the whole file, then two new articles with opening balances), and the office reads in a machine list whose owner is created as a new customer. |
| `8-schedule.spec.ts` | Schema: the office opens the week, taps an unplanned job, gives it to Sara on a day of the week shown, sees it in her cell, and mails the day's job sheets to the technicians (logged only) and in the audit log. |
| `10-account-codes.spec.ts` | A technician on a phone who forgot the password gets a code (read from the backend's log: no mail server in the test), is refused with a wrong one, chooses a new password and is signed in; then changes the address and the password under Inställningar, Mitt konto. |
| `11-settings-and-users.spec.ts` | Inställningar: every role sees only its own groups on a phone (390×844, no sideways scroll, finger-sized rows) and an address typed in by hand opens nothing more; choices are kept on the device; other devices are signed out. Användare: a taken address is explained, someone is added, gets another role and is deactivated, and the only administrator cannot be touched. |
| `13-attendance.spec.ts` | Attendance: a technician clocks in, takes a break offline (the running job pauses), comes back and clocks out; the schedule shows the break; the office reads the week and fetches the payroll file; the admin turns on the work report and the technician sees the same figures. |
| `14-messages.spec.ts` | Meddelanden: the office writes to a technician, who sees the badge on the phone, reads and answers; another technician cannot read it. |
| `16-app-guide.spec.ts` | Someone new asks the assistant how the app works, without a language model: from the help panel to an example question, numbered steps with a link, a follow-up, something the role may not do, and an unknown. Asking how an order is created creates nothing. |
| `17-new-user.spec.ts` | Someone new is greeted, sees the film, is shown around one page at a time, and is not greeted again on another device; the tour can be taken again from the help. Skipping works the same way. |
| `20-deviations-and-templates.spec.ts` | The office makes a service template and an order from it; the technician writes that oil was changed and is told what is missing, without prices; the office must answer before approving, adds the oil and approves; the warehouse handles a deviation but sees none of the invoice's. |
| `22-import-centre.spec.ts` | A list with a wrong row is corrected on the page and read in, refused the second time, and undone; the systems, the export and Fortnox say what is ready; the warehouse does not see Fortnox. |
| `23-van-plan.spec.ts` | The same goods are promised to one job only, and the rest is fetched from another shelf. |
| `24-price-file.spec.ts` | A supplier's price file changes only the company's own articles and is seen on the article; the purchase suggestion says why and what it costs. |
| `25-insights.spec.ts` | The key figures and the value report tell possible from confirmed; the warehouse sees no invoice amounts and the technician no key figures. |
| `26-chemicals.spec.ts` | A chemical gets its safety data sheet, a person writes in what it says, and the technician reads it. |
| `27-addons.spec.ts` | Tillägg: nothing is seen until an administrator turns it on; 2 l missing on the invoice basis is found and corrected without touching the stock; material is taken by a spoken draft and without a connection, once; goods on the way are in neither van; the demo orders 1002, 1006, 1007 and zone B say what they should; every page fits a phone. |
| `99-reliability.spec.ts` | What must never go wrong: the work text survives leaving the page and a server that refuses it; the clock stops when the job goes to someone else; a forgotten clock is confirmed or corrected before approval; an approved price is locked, invoicing is confirmed with amount and customer and a wrong invoice is credited; a date is saved only when typed in full; an order without a machine gets a customer; the same customer is not added twice; a deactivated technician's jobs become free; a job without time bills no time; the number in the menu and the reconciliations fit the screen. |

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
