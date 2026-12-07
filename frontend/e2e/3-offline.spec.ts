// Work without coverage: the app starts without a connection, changes wait
// on the phone and are sent when it comes back, and nothing is ever made
// twice, also when an answer is lost on the way.
import { expect, test } from '@playwright/test'
import {
  PHONE,
  apiWrite,
  appCachedOnDevice,
  goOffline,
  goOnline,
  orderByNumber,
  photoFile,
  signIn,
  syncStatus,
} from './helpers.ts'

const WAITING = 'Väntar på täckning'

test('teknikern arbetar utan täckning och allt kommer fram en gång', async ({ browser }) => {
  const { context, page: first } = await signIn(browser, 'sara@demo.se', PHONE)
  await expect(first.locator('.job-list-item', { hasText: 'Service 90 000 km' })).toBeVisible()
  await appCachedOnDevice(first)
  // The list fetches the user's jobs in the background so they open offline.
  await first.locator('.job-list-item', { hasText: 'Service 90 000 km' }).click()
  await expect(first.getByRole('button', { name: 'Påbörja' })).toBeVisible()
  await first.close()

  // The app was closed; it is opened again in a cellar.
  await context.setOffline(true)
  const page = await context.newPage()
  await page.goto('/jobb')
  await expect(syncStatus(page)).toContainText('Offline')
  await page.locator('.job-list-item', { hasText: 'Service 90 000 km' }).click()

  await page.getByRole('button', { name: 'Påbörja' }).click()
  await expect(page.getByRole('button', { name: 'Pausa' })).toBeVisible()

  await page.getByLabel('Sök artikel').fill('7350012440152')
  await page.getByLabel('Sök artikel').press('Enter')

  const travel = page.locator('section.job-card', { has: page.getByRole('heading', { name: 'Restid och resor' }) })
  await travel.getByRole('button', { name: 'Lägg till restid eller resa' }).click()
  await travel.getByLabel('Antal (h)').fill('0,75')
  await travel.getByLabel('Notering (valfri)').fill('Grillby t/r')
  await travel.getByRole('button', { name: 'Lägg till restid' }).click()

  const photos = page.locator('section.job-card', { has: page.getByRole('heading', { name: /Foton/ }) })
  await photos.getByText('lägg till bildtext').click()
  await photos.getByLabel('Bildtext (valfri)').fill('Glödlampa bytt')
  await photos.locator('input[type=file]').setInputFiles(await photoFile(page))
  await expect(photos.locator('img')).toHaveCount(1)

  await page.locator('textarea.work-text').fill('Service enligt protokoll, bytt glödlampa halvljus vänster.')
  await expect(syncStatus(page)).toContainText('Offline · 5 väntar')
  await expect(page.getByText(WAITING).first()).toBeVisible()

  // Still there after a reload without a connection.
  await page.reload()
  await expect(syncStatus(page)).toContainText('5 väntar')
  await expect(page.locator('textarea.work-text')).toHaveValue('Service enligt protokoll, bytt glödlampa halvljus vänster.')

  await goOnline(context, page)
  await expect(syncStatus(page)).toBeHidden({ timeout: 20_000 })
  await expect(page.getByText(WAITING)).toHaveCount(0)

  const order = await orderByNumber('1003')
  expect(order.work_order.status).toBe('in_progress')
  expect(order.sessions).toHaveLength(1)
  expect(order.lines).toEqual([expect.objectContaining({ name: 'Bromsbelägg sats fram', quantity: 1 })])
  expect(order.charges).toEqual([expect.objectContaining({ kind: 'travel_time', quantity: '0.75', note: 'Grillby t/r' })])
  expect(order.photos).toEqual([expect.objectContaining({ caption: 'Glödlampa bytt' })])
  expect(order.work_order.work_text).toBe('Service enligt protokoll, bytt glödlampa halvljus vänster.')
  await context.close()
})

test('ett svar som går förlorat på vägen ger ingen dubblett', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'patrik@demo.se', PHONE)
  await page.locator('.job-list-item', { hasText: 'Läckage hydraulik' }).click()
  await expect(page.getByRole('button', { name: 'Påbörja' })).toBeVisible()

  // The server saves the travel row, but its answer never reaches the phone.
  let lost = 0
  await page.route('**/api/workshop/work-orders/*/charges', async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.fallback()
    lost += 1
    await route.fetch()
    await route.abort('connectionreset')
  })
  const travel = page.locator('section.job-card', { has: page.getByRole('heading', { name: 'Restid och resor' }) })
  await travel.getByRole('button', { name: 'Lägg till restid eller resa' }).click()
  await travel.getByLabel('Antal (h)').fill('1')
  await travel.getByLabel('Notering (valfri)').fill('Grillby t/r')
  await travel.getByRole('button', { name: 'Lägg till restid' }).click()
  await expect(syncStatus(page)).toContainText('1 väntar')
  expect(lost).toBe(1)

  // Sent again with the same key: the server answers from its record.
  const replayed = page.waitForResponse(
    (response) => response.url().endsWith('/charges') && response.request().method() === 'POST',
  )
  await syncStatus(page).getByRole('button').first().click()
  await page.getByRole('button', { name: 'Skicka nu' }).click()
  const answer = await replayed
  expect(answer.status()).toBe(201)
  expect(answer.headers()['idempotent-replayed']).toBe('true')
  await expect(syncStatus(page)).toBeHidden()

  const order = await orderByNumber('1002')
  expect(order.charges).toEqual([expect.objectContaining({ kind: 'travel_time', quantity: '1.00', note: 'Grillby t/r' })])
  await context.close()
})

test('text skriven samtidigt: den senaste gäller och den andra sparas som tidigare version', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'patrik@demo.se', PHONE)
  await page.locator('.job-list-item', { hasText: 'Läckage hydraulik' }).click()
  await expect(page.locator('textarea.work-text')).toBeVisible()
  const { id } = (await orderByNumber('1002')).work_order

  await goOffline(context, page)
  await page.locator('textarea.work-text').fill('Bytt o-ring på lyftcylindern.')
  await expect(syncStatus(page)).toContainText('1 väntar')

  // Meanwhile the office writes its own text, later than the phone did.
  expect(await apiWrite('kontor@demo.se', 'PATCH', `/workshop/work-orders/${id}`, { work_text: 'Kunden ringde: läckaget gäller även höger sida.' })).toBe(200)

  await goOnline(context, page)
  await expect(syncStatus(page)).toBeHidden({ timeout: 20_000 })
  await page.reload()
  await expect(page.locator('textarea.work-text')).toHaveValue('Kunden ringde: läckaget gäller även höger sida.')
  await page.getByText('Tidigare versioner av texten (1)').click()
  await expect(page.locator('.text-versions')).toContainText('Bytt o-ring på lyftcylindern.')

  const order = await orderByNumber('1002')
  expect(order.text_versions).toEqual([expect.objectContaining({ text: 'Bytt o-ring på lyftcylindern.', reason: 'older_edit' })])
  await context.close()
})
