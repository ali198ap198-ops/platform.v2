// Every role as a person would meet the app: who lands where, what each
// one may see and do, the mistakes a beginner makes, the phone, and the
// documents a customer gets. Nothing may end in an English or raw error,
// and no page may log an error in the console.
import { expect, request as apiRequest, test, type Page } from '@playwright/test'
import { DEMO_PASSWORD, PHONE, apiGet, orderByNumber, signIn } from './helpers.ts'

test.describe.configure({ mode: 'serial' })

const DESKTOP = { viewport: { width: 1280, height: 900 } }

/** Errors the page logged or threw, collected while a test runs. */
function watchErrors(page: Page): string[] {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`))
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const text = message.text()
    // A 4xx answer that the app turns into a Swedish message is expected
    // where a test makes a mistake on purpose; the browser logs those.
    if (/Failed to load resource: the server responded with a status of 4\d\d/.test(text)) return
    errors.push(`console: ${text}`)
  })
  return errors
}

/** The menu items of the signed-in user, as shown on a computer. */
async function menu(page: Page): Promise<string[]> {
  const items = page.getByRole('navigation', { name: 'Meny' }).getByRole('link')
  return (await items.allInnerTexts()).map((text) => text.replace(/\s*\d+ nya$/, '').trim())
}

/** No sideways scrolling: the page fits the screen's width. */
async function fitsWidth(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow, 'horizontal scroll').toBeLessThanOrEqual(1)
}

/** The status of a request made with `email`'s token. */
async function statusAs(email: string, method: string, path: string, data?: unknown): Promise<number> {
  const api = await apiRequest.newContext({ baseURL: 'http://localhost:4173' })
  try {
    const login = await api.post('/api/auth/login', { data: { email, password: DEMO_PASSWORD } })
    const { access_token: token } = (await login.json()) as { access_token: string }
    const response = await api.fetch(`/api${path}`, { method, data, headers: { Authorization: `Bearer ${token}` } })
    return response.status()
  } finally {
    await api.dispose()
  }
}

const ROLES = [
  { email: 'admin@demo.se', start: '/arbetsordrar', sees: ['Arbetsordrar', 'Mina jobb', 'Lager', 'Användare', 'Ändringslogg'], hidden: [] },
  { email: 'kontor@demo.se', start: '/arbetsordrar', sees: ['Arbetsordrar', 'Lager'], hidden: ['Mina jobb', 'Användare', 'Ändringslogg'] },
  { email: 'lager@demo.se', start: '/lager', sees: ['Lager', 'Mina jobb'], hidden: ['Arbetsordrar', 'Användare', 'Ändringslogg'] },
  { email: 'patrik@demo.se', start: '/jobb', sees: ['Mina jobb', 'Lager'], hidden: ['Arbetsordrar', 'Användare'] },
  { email: 'revisor@demo.se', start: '/arbetsordrar', sees: ['Arbetsordrar', 'Lager'], hidden: ['Mina jobb', 'Användare', 'AI-assistent'] },
] as const

for (const role of ROLES) {
  test(`${role.email} landar rätt och ser bara sina sidor`, async ({ browser }) => {
    const { context, page } = await signIn(browser, role.email, DESKTOP)
    const errors = watchErrors(page)
    await expect(page).toHaveURL(new RegExp(`${role.start}(/|$)`))
    const items = await menu(page)
    for (const label of role.sees) expect(items, `${role.email} ser ${label}`).toContain(label)
    for (const label of role.hidden) expect(items, `${role.email} ser inte ${label}`).not.toContain(label)
    await expect(page.getByRole('heading').first()).toBeVisible()
    await fitsWidth(page)
    expect(errors).toEqual([])
    await context.close()
  })
}

test('nybörjarmisstag vid inloggning ger svenska, begripliga meddelanden', async ({ page }) => {
  const errors = watchErrors(page)
  await page.goto('/')
  await page.getByLabel('E-postadress').fill('kontor@demo.se')
  await page.getByLabel('Lösenord', { exact: true }).fill('fel-lösenord')
  await page.getByRole('button', { name: 'Logga in' }).click()
  const alert = page.getByRole('alert')
  await expect(alert).toBeVisible()
  const text = await alert.innerText()
  expect(text).toMatch(/[åäö]|lösenord|e-post/i)
  expect(text).not.toMatch(/invalid|unauthorized|error|detail|\b4\d\d\b/i)
  // The password is still hidden, and the user can try again at once.
  await expect(page.getByLabel('Lösenord', { exact: true })).toHaveAttribute('type', 'password')
  await expect(page.getByRole('button', { name: 'Logga in' })).toBeEnabled()
  expect(errors).toEqual([])
})

test('en roll som skriver in en adress den inte har får en vänlig sida, inte ett fel', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'patrik@demo.se', PHONE)
  const errors = watchErrors(page)
  for (const path of ['/priser', '/anvandare', '/andringslogg', '/pyramid', '/finns-inte']) {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: 'Sidan finns inte' }), path).toBeVisible()
    await expect(page.getByRole('link', { name: 'Till startsidan' })).toBeVisible()
  }
  await page.getByRole('link', { name: 'Till startsidan' }).click()
  await expect(page).toHaveURL(/\/jobb/)
  expect(errors).toEqual([])
  await context.close()
})

test('servern stoppar det rollen inte får göra, även förbi appen', async () => {
  const { id } = (await orderByNumber('1006')).work_order
  const company = { legal_name: 'Försök AB' }
  // Only those who invoice change the seller's details on customer PDFs.
  expect(await statusAs('patrik@demo.se', 'PUT', '/workshop/company-details', company)).toBe(403)
  expect(await statusAs('lager@demo.se', 'PUT', '/workshop/company-details', company)).toBe(403)
  expect(await statusAs('revisor@demo.se', 'PUT', '/workshop/company-details', company)).toBe(403)
  // The invoice check (margins, hours under the clock) is the office's.
  expect(await statusAs('patrik@demo.se', 'GET', `/workshop/work-orders/${id}/billing-check`)).toBe(403)
  expect(await statusAs('lager@demo.se', 'GET', `/workshop/work-orders/${id}/billing-check`)).toBe(403)
  // A reader only reads.
  expect(await statusAs('revisor@demo.se', 'POST', '/workshop/work-orders', { description: 'Test' })).toBe(403)
  expect(await statusAs('revisor@demo.se', 'GET', '/users')).toBe(403)
  // Without signing in, nothing.
  const api = await apiRequest.newContext({ baseURL: 'http://localhost:4173' })
  expect((await api.get('/api/workshop/work-orders')).status()).toBe(401)
  await api.dispose()
})

test('kontoret ser fakturakontrollen och företagsuppgifterna innan kunden får något', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'kontor@demo.se', DESKTOP)
  const errors = watchErrors(page)

  // Seller details: empty fields are flagged, never made up.
  // The old address of the prices leads to Företaget.
  await page.goto('/priser')
  await expect(page).toHaveURL('/foretaget')
  await expect(page.getByText(/9 uppgifter saknas på kundens PDF/)).toBeVisible()
  await page.getByLabel('Bolagsnamn').fill('Demoverkstad i Exempelby AB')
  await page.getByLabel('Timpris (kr/h)').fill('925')
  await page.getByLabel('Välj logga').setInputFiles({
    name: 'logga.png',
    mimeType: 'image/png',
    // A 1 x 1 PNG.
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  })
  await expect(page.getByRole('img', { name: 'Företagets logga' })).toBeVisible()
  // One Spara saves the logo, the details and the price.
  await page.getByRole('button', { name: 'Spara', exact: true }).click()
  await expect(page.getByText(/^Sparat\./)).toBeVisible()
  await expect(page.getByText(/8 uppgifter saknas/)).toBeVisible()
  const company = await apiGet<{ legal_name: string; logo_version: string | null }>('kontor@demo.se', '/workshop/company-details')
  expect(company.legal_name).toBe('Demoverkstad i Exempelby AB')
  expect(company.logo_version).not.toBeNull()
  expect((await apiGet<{ hourly_rate: string }>('kontor@demo.se', '/workshop/prices')).hourly_rate).toBe('925.00')

  // The order waiting in the billing queue opens with its basis.
  const { id } = (await orderByNumber('1006')).work_order
  await page.goto(`/arbetsordrar/${id}`)
  await expect(page.getByRole('button', { name: 'Fakturaunderlag (PDF)' })).toBeVisible()

  const api = await apiRequest.newContext({ baseURL: 'http://localhost:4173' })
  const login = await api.post('/api/auth/login', { data: { email: 'kontor@demo.se', password: DEMO_PASSWORD } })
  const { access_token: token } = (await login.json()) as { access_token: string }
  const pdf = await api.get(`/api/workshop/work-orders/${id}/invoice-basis.pdf`, { headers: { Authorization: `Bearer ${token}` } })
  expect(pdf.ok()).toBe(true)
  expect((await pdf.body()).subarray(0, 5).toString('latin1')).toBe('%PDF-')
  await api.dispose()

  await fitsWidth(page)
  expect(errors).toEqual([])
  await context.close()
})

test('alla roller fungerar i telefonen utan sidledsscroll', async ({ browser }) => {
  for (const role of ROLES) {
    const { context, page } = await signIn(browser, role.email, PHONE)
    const errors = watchErrors(page)
    await expect(page).toHaveURL(new RegExp(`${role.start}(/|$)`))
    await expect(page.getByRole('navigation', { name: 'Sidor' })).toBeVisible()
    await fitsWidth(page)
    // Tap targets in the bottom bar are finger-sized.
    for (const box of await page.getByRole('navigation', { name: 'Sidor' }).getByRole('link').evaluateAll((links) =>
      links.map((link) => link.getBoundingClientRect().height),
    )) {
      expect(box, `${role.email} flikhöjd`).toBeGreaterThanOrEqual(44)
    }
    expect(errors, role.email).toEqual([])
    await context.close()
  }
})
