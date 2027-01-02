// Tillägg: nothing of it is seen until an administrator turns it on. Then
// the shortage on an invoice basis is found and corrected, material is
// taken by voice draft and without a connection, goods travel between two
// places, and the demo's own orders say what they should.
import { expect, test, type Browser, type Page } from '@playwright/test'
import { PHONE, apiGet, apiWrite, appCachedOnDevice, goOffline, goOnline, orderByNumber, signIn } from './helpers.ts'

const ADMIN = 'admin@demo.se'
const OFFICE = 'kontor@demo.se'
const SARA = 'sara@demo.se'
const DESK = { viewport: { width: 1280, height: 900 } }

type Addon = { key: string; enabled: boolean }
type Part = { id: string; article_number: string; stock: number; stock_balances?: { location_id: string; quantity: number }[] }
type Place = { id: string; code: string }
type Order = { id: string; order_number: string; description: string | null }

const switches = async (enabled: boolean) => {
  for (const each of await apiGet<Addon[]>(ADMIN, '/workshop/addons/switches'))
    if (each.enabled !== enabled) expect(await apiWrite(ADMIN, 'PUT', `/workshop/addons/switches/${each.key}`, { enabled })).toBe(200)
}
const part = async (number: string) => (await apiGet<Part[]>(ADMIN, '/workshop/parts')).find((each) => each.article_number === number)!
const place = async (code: string) => (await apiGet<Place[]>(ADMIN, '/workshop/locations')).find((each) => each.code === code)!
const at = async (number: string, code: string) => {
  const where = await place(code)
  return Number((await part(number)).stock_balances?.find((each) => each.location_id === where.id)?.quantity ?? 0)
}

/** An order of its own for Sara, on the tractor. */
async function newOrder(description: string): Promise<Order> {
  const machine = (await apiGet<{ id: string; machine_number: string }[]>(ADMIN, '/workshop/machines')).find((each) => each.machine_number === 'MK-1310')!
  const sara = (await apiGet<{ id: string; email: string }[]>(ADMIN, '/workshop/technicians')).find((each) => each.email === SARA)!
  expect(await apiWrite(ADMIN, 'POST', '/workshop/work-orders', { description, machine_id: machine.id, assigned_to: sara.id })).toBe(201)
  return (await apiGet<Order[]>(ADMIN, '/workshop/work-orders')).find((each) => each.description === description)!
}

async function opened(browser: Browser, email: string, path: string, options = DESK as Parameters<typeof signIn>[2]) {
  const session = await signIn(browser, email, options)
  const errors: string[] = []
  session.page.on('pageerror', (error) => errors.push(error.message))
  await session.page.goto(path)
  return { ...session, errors }
}

const noSidewaysScroll = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)

test.afterAll(() => switches(false))

test('inget syns förrän administratören slår på det', async ({ browser }) => {
  const sara = await opened(browser, SARA, '/')
  await expect(sara.page.locator('.sidebar')).toBeVisible()
  await expect(sara.page.getByRole('link', { name: 'Tillägg' })).toHaveCount(0)

  const { context, page } = await opened(browser, ADMIN, '/installningar')
  await expect(page.locator('.sidebar').getByRole('link', { name: 'Tillägg' })).toHaveCount(0)
  await page.goto('/tillagg')
  await expect(page.getByText('Inga tillägg är på')).toBeVisible()
  const first = page.getByRole('switch').first()
  await first.click()
  await expect(first).toBeChecked()
  await expect(page.locator('.sidebar').getByRole('link', { name: 'Tillägg' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('switch').first()).toBeChecked()
  await switches(true)
  await sara.page.reload()
  await expect(sara.page.locator('.sidebar').getByRole('link', { name: 'Tillägg' })).toBeVisible()
  await sara.page.goto('/tillagg')
  await expect(sara.page.getByRole('switch')).toHaveCount(0)
  await expect(sara.page.getByRole('link', { name: /Garantiärenden/ })).toHaveCount(0)
  await context.close()
  await sara.context.close()
})

test('2 liter saknas på underlaget, och kompletteras utan att lagret ändras', async ({ browser }) => {
  await switches(true)
  const oil = await part('40-0599')
  const van = await place('BIL-SARA')
  expect(await apiWrite(ADMIN, 'POST', '/workshop/transfers', { part_id: oil.id, quantity: 20, from_location_id: (await place('2B')).id, to_location_id: van.id })).toBe(201)
  const order = await newOrder('E2E olja på underlaget')
  const started = await at('40-0599', 'BIL-SARA')

  // Spoken, or typed when there is no microphone: the same draft.
  const sara = await opened(browser, SARA, `/tillagg/order/${order.id}/registrera`, PHONE)
  await sara.page.getByLabel(/Säg eller skriv/).fill('tolv komma fem liter motorolja lös från Saras bil')
  await sara.page.getByRole('button', { name: 'Tolka texten' }).click()
  await expect(sara.page.locator('.addon-active')).toContainText('BIL-SARA')
  await expect(sara.page.getByLabel('Mängd (l)')).toHaveValue('12,5')
  await sara.page.getByRole('button', { name: /^Spara på order/ }).click()
  await expect(sara.page.getByText(/Kvitto: 12,5 l Motorolja/)).toBeVisible()
  await expect(sara.page.getByText('Synkad')).toHaveCount(1)
  expect(await at('40-0599', 'BIL-SARA')).toBe(started - 12.5)

  await sara.page.getByRole('link', { name: 'Uttag och returer' }).click()
  await expect(sara.page.getByText('Hemplats:')).toContainText('2B')
  await sara.page.getByRole('button', { name: 'Lämna tillbaka' }).click()
  await sara.page.getByLabel(/^Mängd/).fill('2,5')
  await sara.page.getByLabel('Orsak').fill('Blev över')
  await sara.page.getByRole('button', { name: 'Spara retur' }).click()
  await expect(sara.page.getByText('Retur: 2,5 l')).toBeVisible()
  expect(await at('40-0599', 'BIL-SARA')).toBe(started - 10)
  expect(await noSidewaysScroll(sara.page)).toBe(true)

  expect(await apiWrite(SARA, 'POST', `/workshop/work-orders/${order.id}/complete`, { work_text: 'Bytt olja.' })).toBe(200)
  const { context, page, errors } = await opened(browser, OFFICE, `/tillagg/order/${order.id}/underlag`)
  await page.getByRole('button', { name: 'Registrera underlag eller faktura' }).click()
  await page.getByLabel(/^System/).fill('Testsystem')
  await page.getByLabel(/referens|nummer/i).first().fill('U-1')
  await page.getByLabel(/Motorolja/).fill('8')
  await page.getByRole('button', { name: 'Spara och jämför' }).click()
  await expect(page.getByText('2 liter saknas på underlaget')).toBeVisible()
  await page.getByText(/^Källor/).first().click()
  await expect(page.getByText(/Uttag: 12,5 l/)).toBeVisible()
  await expect(page.getByText(/Retur: 2,5 l/)).toBeVisible()
  const sum = (await orderByNumber(order.order_number)).basis.total_amount

  await page.getByRole('button', { name: 'Komplettera underlag' }).dblclick()
  await expect(page.getByText('Underlaget är kompletterat.')).toBeVisible()
  await page.reload()
  await expect(page.getByText('2 liter saknas på underlaget')).toHaveCount(0)
  expect(await at('40-0599', 'BIL-SARA')).toBe(started - 10)
  expect((await orderByNumber(order.order_number)).basis.total_amount).toBe(sum)
  const control = await apiGet<{ decisions: { kind: string; quantity: string }[]; materials: { part_id: string; missing: string }[] }>(ADMIN, `/workshop/addons/basis-control/${order.id}`)
  expect(control.decisions).toHaveLength(1)
  expect(control.materials.find((each) => each.part_id === oil.id)!.missing).toBe('0')
  const admin = await opened(browser, ADMIN, '/tillagg/underlag')
  await expect(admin.page.getByRole('listitem').filter({ hasText: order.order_number })).toContainText('Stämmer')
  expect([...errors, ...sara.errors, ...admin.errors]).toEqual([])
  for (const each of [context, sara.context, admin.context]) await each.close()
})

test('utan täckning sparas uttaget en gång, och utkastet säger vilken order det hör till', async ({ browser }) => {
  await switches(true)
  const [first, second] = [await newOrder('E2E flygläge ett'), await newOrder('E2E flygläge två')]
  const before = await at('40-0610', 'BIL-SARA')
  const { context, page } = await opened(browser, SARA, `/tillagg/order/${first.id}/registrera`, PHONE)
  await appCachedOnDevice(page)
  await page.getByLabel(/Säg eller skriv/).fill('ett stycken oljefilter från Saras bil')
  await page.getByRole('button', { name: 'Tolka texten' }).click()
  await expect(page.getByLabel('Mängd (st)')).toHaveValue('1')

  // Another order is opened with the row begun: it is not carried along.
  await page.goto(`/tillagg/order/${second.id}/registrera`)
  await expect(page.getByRole('alert')).toContainText(`order ${first.order_number}`)
  await page.goto(`/tillagg/order/${first.id}/registrera`)
  await expect(page.getByLabel('Mängd (st)')).toHaveValue('1')

  await goOffline(context, page)
  await page.getByRole('button', { name: /^Spara på order/ }).dblclick()
  await expect(page.getByText('Väntar', { exact: true })).toHaveCount(1)
  await page.reload()
  await expect(page.getByText('Väntar', { exact: true })).toHaveCount(1)
  await goOnline(context, page)
  await expect(page.getByText('Synkad')).toHaveCount(1)
  await goOffline(context, page)
  await goOnline(context, page)
  expect(await at('40-0610', 'BIL-SARA')).toBe(before - 1)
  expect((await orderByNumber(first.order_number)).lines).toHaveLength(1)
  expect((await orderByNumber(second.order_number)).lines).toHaveLength(0)
  await context.close()
})

test('det som är på väg mellan två bilar finns inte i någon av dem', async ({ browser }) => {
  await switches(true)
  const before = { patrik: await at('90-0825', 'BIL-PATRIK'), sara: await at('90-0825', 'BIL-SARA') }
  const { context, page } = await opened(browser, 'patrik@demo.se', '/tillagg/sandningar', PHONE)
  await page.getByRole('combobox', { name: /^Till/ }).selectOption((await place('BIL-SARA')).id)
  await page.getByLabel('Lägg till artikel').fill('90-0825')
  await page.getByRole('button', { name: /Skruv M8x25/ }).click()
  await page.getByLabel(/^Skruv M8x25/).fill('10')
  await page.getByRole('button', { name: 'Skicka' }).click()
  await expect(page.getByText('Mottagaren bekräftar')).toBeVisible()
  expect(await at('90-0825', 'BIL-PATRIK')).toBe(before.patrik - 10)
  expect(await at('90-0825', 'BIL-SARA')).toBe(before.sara)
  await expect(page.getByRole('button', { name: 'Ta emot' })).toHaveCount(0)
  const sara = await opened(browser, SARA, '/tillagg/sandningar', PHONE)
  await sara.page.getByRole('button', { name: 'Ta emot' }).click()
  await expect(sara.page.getByText('Mottagningen är sparad.')).toBeVisible()
  expect(await at('90-0825', 'BIL-SARA')).toBe(before.sara + 10)
  await context.close()
  await sara.context.close()
})

test('demofallen: 1002, 1006, 1007 och zon B', async ({ browser }) => {
  await switches(true)
  // 1002: the hose is short on its own, the screws are not.
  const { context, page, errors } = await opened(browser, OFFICE, '/tillagg/planering')
  const card = page.locator('.addon-job').filter({ hasText: 'Order 1002' })
  await expect(card).toContainText('Hydraulslang')
  await expect(card).not.toContainText('Skruv')

  // 1006: taken from Sara's van, while 2B and 8D are where they live.
  const done = await orderByNumber('1006')
  const id = (await apiGet<Order[]>(ADMIN, '/workshop/work-orders')).find((each) => each.order_number === '1006')!.id
  await page.goto(`/tillagg/order/${id}/uttag`)
  await expect(page.getByText(/Togs från Servicebil Sara \(BIL-SARA\)\. Hemplats: .*2B/)).toBeVisible()
  await expect(page.getByText(/Togs från Servicebil Sara \(BIL-SARA\)\. Hemplats: .*8D/)).toBeVisible()
  // 50 minutes are billed per started quarter: one hour.
  expect(done.work_order.billed_hours).toBe('1.00')

  // 1007: what 0999 took is history, not a charge.
  const next = await orderByNumber('1007')
  expect(next.lines).toHaveLength(0)
  const planned = (await apiGet<Order[]>(ADMIN, '/workshop/work-orders')).find((each) => each.order_number === '1007')!
  const suggested = await apiGet<{ text_suggests: unknown[]; not_on_basis: unknown[] }>(SARA, `/workshop/addons/material-check/${planned.id}`)
  expect(suggested.not_on_basis).toEqual([])
  // Zone B: -225 and -290 kr are -515 kr; the hose without a label has no
  // value and stands by itself, and nothing is approved yet.
  const counts = await apiGet<{ id: string; name: string }[]>(ADMIN, '/workshop/stock-counts')
  const zone = await apiGet<{ status: string; difference_value: string; lines: { difference_value: string | null }[]; unknowns: { description: string; resolution: string | null }[] }>(
    ADMIN, `/workshop/stock-counts/${counts.find((each) => each.name === 'Inventering zon B')!.id}`,
  )
  expect(zone.lines.map((each) => Number(each.difference_value)).filter(Boolean).sort((a, b) => a - b)).toEqual([-290, -225])
  expect(Number(zone.difference_value)).toBe(-515)
  expect(zone.status).toBe('review')
  expect(zone.unknowns).toEqual([expect.objectContaining({ description: expect.stringContaining('hydraulslang'), resolution: null })])
  expect(errors).toEqual([])
  await context.close()
})

test('varje sida öppnas i telefonen utan fel och utan sidoscroll', async ({ browser }) => {
  await switches(true)
  const order = (await apiGet<Order[]>(ADMIN, '/workshop/work-orders')).find((each) => each.order_number === '1006')!
  const { context, page, errors } = await opened(browser, ADMIN, '/tillagg', PHONE)
  await expect(page.locator('.job-list-item')).toHaveCount(10)
  const links = await page.locator('a[href^="/tillagg/"]:not([href*="/order/"])').evaluateAll((all) => all.map((each) => each.getAttribute('href')!))
  await page.goto(`/tillagg/order/${order.id}`)
  await expect(page.getByRole('heading', { name: 'Order 1006' })).toBeVisible()
  const sections = await page.locator('nav.addon-tabs a').evaluateAll((all) => all.map((each) => each.getAttribute('href')!))
  expect(sections.length).toBe(7)
  for (const path of [...links, ...sections]) {
    await page.goto(path)
    await expect(page.locator('.addon-page h1')).toBeVisible()
    await expect(page.getByText(/^Hämtar/)).toHaveCount(0)
    await expect(page.locator('.job-error')).toHaveCount(0)
    expect(await noSidewaysScroll(page), path).toBe(true)
  }
  expect(errors).toEqual([])
  await context.close()
})
