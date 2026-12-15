// A stock count: the warehouse worker counts zone A on the phone and sends
// it for review; the administrator, who did not count, approves it, and
// the stock follows the count.
import { expect, test } from '@playwright/test'
import { PHONE, apiGet, signIn } from './helpers.ts'

type Count = { id: string; name: string; status: string; line_count: number; counted_count: number }

test('lagret inventerar zon A och administratören godkänner', async ({ browser }) => {
  const before = await apiGet<Count[]>('admin@demo.se', '/workshop/stock-counts')
  const warehouse = await signIn(browser, 'lager@demo.se', PHONE)
  const page = warehouse.page

  await page.goto('/lager/inventering')
  const form = page.locator('form.panel-card', { hasText: 'Starta inventering' })
  await form.getByText('Hel inventering').click()
  const zoneA = await form.locator('select option', { hasText: 'Zon A' }).first().getAttribute('value')
  await form.locator('select').first().selectOption(zoneA!)
  await form.getByRole('button', { name: 'Starta inventering' }).click()

  const panel = page.locator('.count-panel')
  await expect(panel).toBeVisible()
  // Every line in the zone, shelf by shelf, in the order you walk them.
  await expect(panel.locator('.count-place').first()).toBeVisible()
  const rows = panel.locator('li.count-line')
  const count = await rows.count()
  expect(count).toBeGreaterThan(1)

  // Three of the first article are found: typed, and Enter saves the line
  // and hands the focus back to the scanner field. Every other bin is
  // empty: one tap each.
  const amount = rows.nth(0).locator('input.count-amount')
  await amount.fill('3')
  await amount.press('Enter')
  await expect(panel.getByText(/^Sparat: .*totalt 3 st/)).toBeVisible()
  await expect(panel.getByLabel('Skanna hylla eller artikel')).toBeFocused()
  for (let index = 1; index < count; index++) {
    await rows.nth(index).getByRole('button', { name: '0 st (Tom hylla)' }).click()
    await expect(rows.nth(index)).toHaveClass(/counted/)
  }
  await expect(panel.getByText(`Räknade ${count} av ${count}`)).toBeVisible()

  await page.getByRole('button', { name: 'Skicka till granskning' }).click()
  await expect(page.locator('.count-status.review').first()).toBeVisible()
  await warehouse.context.close()

  const counts = await apiGet<Count[]>('admin@demo.se', '/workshop/stock-counts')
  const created = counts.find((count) => !before.some((old) => old.id === count.id))
  expect(created?.status).toBe('review')
  expect(created?.counted_count).toBe(created?.line_count)

  const admin = await signIn(browser, 'admin@demo.se', { viewport: { width: 1280, height: 900 } })
  await admin.page.goto('/lager/inventering')
  await admin.page.locator('tr', { hasText: created!.name }).filter({ hasText: 'Granskas' }).getByRole('button', { name: 'Granska' }).click()
  await admin.page.getByRole('button', { name: 'Godkänn inventeringen' }).click()
  await admin.page.getByRole('button', { name: 'Bekräfta godkännande' }).click()
  await expect(admin.page.locator('.count-header .count-status')).toHaveText('Godkänd')
  await admin.context.close()

  const after = await apiGet<Count>('admin@demo.se', `/workshop/stock-counts/${created!.id}`)
  expect(after.status).toBe('approved')
})

type CountDetail = Count & {
  lines: { id: string; article_number: string; tracking: string; counted: number | null; location_code: string }[]
}

test('snabbläge sparar varje skanning direkt och varnar när någon annan redan räknat', async ({ browser }) => {
  const before = await apiGet<Count[]>('admin@demo.se', '/workshop/stock-counts')
  const warehouse = await signIn(browser, 'lager@demo.se', PHONE)
  const page = warehouse.page
  await page.goto('/lager/inventering')
  const form = page.locator('form.panel-card', { hasText: 'Starta inventering' })
  await form.getByText('Hel inventering').click()
  const zoneA = await form.locator('select option', { hasText: 'Zon A' }).first().getAttribute('value')
  await form.locator('select').first().selectOption(zoneA!)
  await form.getByRole('button', { name: 'Starta inventering' }).click()
  const panel = page.locator('.count-panel')
  await expect(panel).toBeVisible()

  const counts = await apiGet<Count[]>('admin@demo.se', '/workshop/stock-counts')
  const created = counts.find((count) => !before.some((old) => old.id === count.id))!
  const detail = await apiGet<CountDetail>('admin@demo.se', `/workshop/stock-counts/${created.id}`)
  const target = detail.lines.find((line) => line.tracking === 'none')!
  // Only this line: another line with the same article elsewhere would ask where.
  const scan = panel.getByLabel('Skanna hylla eller artikel')

  await panel.getByLabel('Snabbläge: varje skanning är +1 och sparas direkt').check()
  await scan.fill(target.location_code)
  await scan.press('Enter')
  for (let index = 0; index < 2; index++) {
    await scan.fill(target.article_number)
    await scan.press('Enter')
  }
  await expect(panel.getByText(new RegExp(`^\\+1 ${target.article_number}.*totalt 2`))).toBeVisible()
  await expect
    .poll(async () => (await apiGet<CountDetail>('admin@demo.se', `/workshop/stock-counts/${created.id}`)).lines.find((line) => line.id === target.id)?.counted)
    .toBe(2)
  // The choice stays on the device.
  await page.reload()
  await page.locator('tr', { hasText: created.name }).getByRole('button', { name: 'Räkna' }).click()
  await expect(page.locator('.count-panel').getByLabel('Snabbläge: varje skanning är +1 och sparas direkt')).toBeChecked()
  await warehouse.context.close()

  // The administrator scans the same article: warned, nothing saved.
  const admin = await signIn(browser, 'admin@demo.se', PHONE)
  await admin.page.goto('/lager/inventering')
  await admin.page.locator('tr', { hasText: created.name }).filter({ hasText: 'Räknas' }).getByRole('button', { name: 'Räkna' }).click()
  const adminPanel = admin.page.locator('.count-panel')
  const adminScan = adminPanel.getByLabel('Skanna hylla eller artikel')
  await adminScan.fill(target.location_code)
  await adminScan.press('Enter')
  await adminScan.fill(target.article_number)
  await adminScan.press('Enter')
  await expect(adminPanel.getByText(/Obs: Lager har redan räknat raden/)).toBeVisible()
  await admin.context.close()
  const after = await apiGet<CountDetail>('admin@demo.se', `/workshop/stock-counts/${created.id}`)
  expect(after.lines.find((line) => line.id === target.id)?.counted).toBe(2)
})
