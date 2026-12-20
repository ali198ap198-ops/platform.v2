// Schema: the office plans a job on a technician's day from the week view
// and mails the day's job sheets to the technicians (logged only: no mail
// server in the test).
import { expect, test } from '@playwright/test'
import { apiGet, orderByNumber, signIn } from './helpers.ts'
import { dayLabel, startWeek } from '../src/office/scheduleLogic.ts'
import { addDays, todayIso } from '../src/shared/lots.ts'

test('kontoret planerar ett jobb i schemat och mejlar dagens arbetsordrar', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'kontor@demo.se', { viewport: { width: 1440, height: 900 } })
  await page.goto('/schema')
  await expect(page.getByRole('link', { name: 'Schema' })).toHaveAttribute('aria-current', 'page')
  // The week that is shown: from Monday, or next week at the weekend.
  const day = addDays(startWeek(todayIso()), 2)

  await page.locator('.schedule-job', { hasText: '1004' }).first().click()
  const editor = page.locator('.schedule-editor')
  await editor.getByLabel('Tekniker').selectOption({ label: 'Sara' })
  await editor.getByLabel('Dag', { exact: true }).fill(day)
  await editor.getByRole('button', { name: 'Spara' }).click()
  await expect(page.getByText(`1004 är planerad ${dayLabel(day)} för Sara.`)).toBeVisible()
  await expect(page.getByRole('cell', { name: `Sara, ${dayLabel(day)}` })).toContainText('1004')

  const { work_order: order } = await orderByNumber('1004')
  expect(order.planned_date).toBe(day)

  await page.getByRole('button', { name: `Skicka arbetsordrarna för ${dayLabel(day)} till teknikerna` }).click()
  await expect(page.getByText(new RegExp(`Arbetsordrarna för ${dayLabel(day)} är skickade till .*Sara \\(1\\)`))).toBeVisible()
  const log = await apiGet<{ details: { document: string; to: string[]; order_number: string } }[]>(
    'admin@demo.se',
    '/audit-log?action=work_order.emailed',
  )
  expect(log.some((entry) => entry.details.order_number === '1004' && entry.details.to.includes('sara@demo.se'))).toBe(true)
  await context.close()
})
