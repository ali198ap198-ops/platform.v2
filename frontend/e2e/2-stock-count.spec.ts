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
  const places = await panel.locator('select').first().locator('option').evaluateAll((options) =>
    options.map((option) => (option as HTMLOptionElement).value),
  )
  expect(places.length).toBeGreaterThan(1)

  // Three of the first article are found; everything else is not there.
  let first = true
  for (const place of places) {
    await panel.locator('select').first().selectOption(place)
    const rows = panel.locator('li.count-line')
    const count = await rows.count()
    // The zone itself holds nothing; its shelves do.
    if (count === 0) continue
    for (let index = 0; index < count; index++) {
      const row = rows.nth(index)
      if (first) {
        await row.locator('input').fill('3')
        first = false
      } else {
        await row.getByRole('button', { name: '0 här' }).click()
      }
    }
    await panel.getByRole('button', { name: /Spara räkning/ }).click()
    await expect(panel.getByText(/^Sparat/)).toBeVisible()
  }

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
