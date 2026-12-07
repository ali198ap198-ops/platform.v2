// The job from start to invoice: the technician does the job on the phone,
// the office adjusts the invoice basis, downloads it and marks it invoiced.
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { PHONE, orderByNumber, signIn } from './helpers.ts'

test.describe.configure({ mode: 'serial' })

const WORK_TEXT = 'Bytt bromsbelägg fram, rengjort oken och provkört.'

test('teknikern gör jobbet i telefonen och skickar det till fakturering', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'patrik@demo.se', PHONE)

  await page.locator('.job-list-item', { hasText: 'Gnissel från bromsar fram' }).click()
  await expect(page.getByText('MK-0877').first()).toBeVisible()
  // Opening the job does not start the clock.
  await expect(page.getByText('Klockan startar när du trycker på Påbörja.')).toBeVisible()

  await page.getByRole('button', { name: 'Påbörja' }).click()
  await expect(page.getByRole('button', { name: 'Pausa' })).toBeVisible()

  // The brake pads by their EAN, as a hand scanner types it.
  await page.getByLabel('Sök artikel').fill('7350012440152')
  await page.getByLabel('Sök artikel').press('Enter')
  await expect(page.locator('section.job-card', { hasText: 'Bromsbelägg sats fram' }).first()).toBeVisible()

  const travel = page.locator('section.job-card', { has: page.getByRole('heading', { name: 'Restid och resor' }) })
  await travel.getByRole('button', { name: 'Lägg till restid eller resa' }).click()
  await travel.getByLabel('Antal (h)').fill('0,5')
  await travel.getByLabel('Notering (valfri)').fill('Enköping t/r')
  await travel.getByRole('button', { name: 'Lägg till restid' }).click()
  await expect(travel.getByText('Enköping t/r')).toBeVisible()

  await page.locator('textarea.work-text').fill(WORK_TEXT)
  await page.getByRole('button', { name: 'Klar – skicka till fakturering' }).click()
  await expect(page.getByText('Klart! Ordern ligger nu hos kontoret för fakturering.')).toBeVisible()

  const order = await orderByNumber('1001')
  expect(order.work_order.status).toBe('completed')
  expect(order.work_order.work_text).toBe(WORK_TEXT)
  expect(order.lines).toEqual([expect.objectContaining({ name: 'Bromsbelägg sats fram', quantity: 1 })])
  expect(order.charges).toEqual([expect.objectContaining({ kind: 'travel_time', quantity: '0.50', note: 'Enköping t/r' })])
  expect(order.sessions).toHaveLength(1)
  expect(order.sessions[0]!.ended_at).not.toBeNull()
  await context.close()
})

test('kontoret justerar underlaget, laddar ner det och markerar ordern fakturerad', async ({ browser }) => {
  const { id } = (await orderByNumber('1001')).work_order
  const { context, page } = await signIn(browser, 'kontor@demo.se', { viewport: { width: 1280, height: 900 } })

  await page.getByPlaceholder('Sök kund, maskin eller ordernummer').fill('1001')
  await page.locator('.job-list-item', { hasText: 'MK-0877' }).click()
  await expect(page).toHaveURL(`/arbetsordrar/${id}`)

  // The hours worked are rounded to started quarters; the office bills 1.5 h.
  await page.getByRole('button', { name: 'Ändra Arbete' }).click()
  await page.getByLabel('Debiterade timmar (h)').fill('1,5')
  await page.getByRole('button', { name: 'Spara', exact: true }).click()
  await expect(page.locator('.basis-line', { hasText: 'Arbete' })).toContainText('1,5 h')

  const downloading = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Fakturaunderlag (PDF)' }).click()
  const download = await downloading
  expect(download.suggestedFilename()).toBe('fakturaunderlag-1001.pdf')
  const pdf = await readFile((await download.path())!)
  expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-')

  await page.getByRole('button', { name: 'Markera fakturerad' }).click()
  await expect(page.getByText('Markerad som fakturerad. Underlaget är låst.')).toBeVisible()

  const order = await orderByNumber('1001')
  expect(order.work_order.status).toBe('invoiced')
  expect(order.work_order.billed_hours).toBe('1.50')
  expect(order.work_order.invoiced_at).not.toBeNull()
  await context.close()
})
