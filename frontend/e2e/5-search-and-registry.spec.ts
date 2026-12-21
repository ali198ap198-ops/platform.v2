// Finding a machine by part of what is on it, and customers and machine
// cards on pages of their own.
import { expect, test } from '@playwright/test'
import { PHONE, signIn } from './helpers.ts'

test.describe.configure({ mode: 'serial' })

test('teknikern hittar jobbet med modellen eller en del av MK-numret', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'patrik@demo.se', PHONE)
  const search = page.getByLabel('Sök bland jobben')

  // The model alone, part of the MK number, and both in any order.
  for (const query of ['r450', '0877', 'scania 0877', 'MK0877']) {
    await search.fill(query)
    await expect(page.locator('.job-list-item', { hasText: 'MK-0877' }).first()).toBeVisible()
    await expect(page.locator('.job-list-item', { hasText: 'MK-1310' })).toHaveCount(0)
  }
  await search.fill('6155r')
  await expect(page.locator('.job-list-item', { hasText: 'MK-1310' }).first()).toBeVisible()
  await search.fill('finns inte')
  await expect(page.getByText('Inget jobb matchar "finns inte".')).toBeVisible()
  await search.fill('')
  await expect(page.getByRole('heading', { name: 'Idag' })).toBeVisible()
  await context.close()
})

test('kontoret har kunder och maskiner på var sin sida', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'kontor@demo.se', { viewport: { width: 1280, height: 900 } })

  await page.getByRole('link', { name: 'Kunder', exact: true }).click()
  await expect(page).toHaveURL('/kunder')
  const customerRow = (name: string) => page.locator('.customer-list > li', { hasText: name })
  await expect(customerRow('Ekholms')).toBeVisible()
  await expect(customerRow('Ekholms')).toContainText('2 maskiner')
  // No machine cards in the customer list.
  await expect(page.getByText('MK-0877')).toHaveCount(0)
  await page.getByLabel('Sök kund').fill('10112')
  await expect(page.locator('.customer-list > li')).toHaveCount(1)
  await expect(page.locator('.customer-list > li')).toContainText('Lindqvist')
  await page.getByLabel('Sök kund').fill('ekholm')

  // Tapping a customer shows what they own and their jobs.
  await customerRow('Ekholms').getByRole('link').click()
  await expect(page).toHaveURL(/\/kunder\/.+/)
  await expect(page.getByRole('heading', { name: /Ekholms Åkeri AB/ })).toBeVisible()
  const owned = page.locator('.customer-machines > li')
  await expect(owned.filter({ hasText: 'MK-0877' })).toBeVisible()
  await expect(owned.filter({ hasText: 'MK-1042' })).toBeVisible()
  await expect(owned.filter({ hasText: 'MK-1310' })).toHaveCount(0)
  await expect(page.locator('.job-list > li', { hasText: '1005' })).toBeVisible()
  await page.getByRole('link', { name: 'Alla kunder' }).click()
  await expect(page).toHaveURL('/kunder')

  // All machine cards on their own page.
  await page.getByRole('link', { name: 'Maskiner', exact: true }).click()
  await expect(page).toHaveURL('/maskiner')
  await page.getByLabel('Sök maskin').fill('6155')
  await expect(page.locator('.registry > li')).toHaveCount(1)
  await expect(page.locator('.registry > li')).toContainText('MK-1310')
  await page.getByLabel('Sök maskin').fill('bxt19c')
  await expect(page.locator('.registry > li')).toContainText('MK-0951')

  // A new work order: typing the model picks the machine.
  await page.getByRole('link', { name: 'Ny arbetsorder' }).click()
  await expect(page.getByRole('heading', { name: 'Ny arbetsorder' })).toBeVisible()
  await page.getByLabel('Sök maskin').fill('hilux')
  await expect(page.getByLabel('Maskin', { exact: true })).toHaveValue(/.+/)
  await expect(page.getByLabel('Maskin', { exact: true }).locator('option:checked')).toContainText('MK-0951')
  await expect(page.locator('p.job-note', { hasText: 'Bygg & Mark' })).toBeVisible()
  await context.close()
})
