// E-mail from the app: the office sends a technician the job sheet of an
// order. The e2e backend has no mail server, so the mail is only written
// to the log (testläge) and the audit log says who sent what to whom.
import { expect, test } from '@playwright/test'
import { apiGet, orderByNumber, signIn } from './helpers.ts'

test('kontoret mejlar arbetsordern till teknikern', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'kontor@demo.se', { viewport: { width: 1280, height: 900 } })
  const { id } = (await orderByNumber('1004')).work_order
  await page.goto(`/arbetsordrar/${id}`)

  await page.getByRole('button', { name: 'Skicka med e-post' }).click()
  const choice = (name: string) => page.locator('.email-form .segmented label', { hasText: name })
  // Before the job is done the job sheet comes first; 1004 has no
  // technician yet, so no address is suggested.
  await expect(page.getByRole('radio', { name: 'Arbetsorder' })).toBeChecked()
  await expect(page.getByLabel('Till', { exact: true })).toHaveValue('')
  // The service report goes to the customer.
  await choice('Servicerapport').click()
  await expect(page.getByLabel('Till', { exact: true })).toHaveValue('ekonomi@ekholms-akeri.example')
  await choice('Arbetsorder').click()

  await page.getByLabel('Till', { exact: true }).fill('patrik@demo.se, inte-en-adress')
  await page.getByRole('button', { name: 'Skicka', exact: true }).click()
  await expect(page.getByText('"inte-en-adress" ser inte ut som en e-postadress.')).toBeVisible()

  // Anyone can be picked: tap a person to add them, tap again to remove.
  const till = page.getByLabel('Till', { exact: true })
  const person = (name: string) => page.getByRole('group', { name: 'Välj mottagare' }).getByRole('button', { name })
  await till.fill('')
  await person('Patrik').click()
  await person('Sara').click()
  await expect(till).toHaveValue('patrik@demo.se, sara@demo.se')
  await person('Sara').click()
  await person('Mig själv').click()
  await expect(person('Patrik')).toHaveAttribute('aria-pressed', 'true')
  await expect(till).toHaveValue('patrik@demo.se, kontor@demo.se')
  await page.getByLabel('Meddelande (valfritt)').fill('Ta med nya bromsbelägg.')
  await page.getByRole('button', { name: 'Skicka', exact: true }).click()
  await expect(page.getByText(/Testläge: .*patrik@demo\.se, kontor@demo\.se/)).toBeVisible()

  const log = await apiGet<{ details: { document: string; to: string[]; order_number: string } }[]>(
    'admin@demo.se',
    '/audit-log?action=work_order.emailed',
  )
  expect(log[0]?.details).toEqual({ order_number: '1004', document: 'job_sheet', to: ['patrik@demo.se', 'kontor@demo.se'] })
  await context.close()
})
