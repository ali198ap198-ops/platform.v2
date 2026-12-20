// Schema: the office plans a job on a technician's day from the week view
// and mails the day's job sheets to the technicians (logged only: no mail
// server in the test).
import { expect, test } from '@playwright/test'
import { apiGet, orderByNumber, signIn } from './helpers.ts'

const WEEKDAYS = ['sön', 'mån', 'tis', 'ons', 'tors', 'fre', 'lör']

// Wednesday of the week the schedule opens on: this week, or next week at
// the weekend (as src/office/scheduleLogic.ts startWeek). Local dates.
function wednesdayShown(): Date {
  const day = new Date()
  day.setHours(12, 0, 0, 0)
  const weekday = (day.getDay() + 6) % 7
  day.setDate(day.getDate() - weekday + (weekday >= 5 ? 7 : 0) + 2)
  return day
}

const iso = (day: Date) =>
  `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
const dayLabel = (day: Date) => `${WEEKDAYS[day.getDay()]} ${day.getDate()}/${day.getMonth() + 1}`

test('kontoret planerar ett jobb i schemat och mejlar dagens arbetsordrar', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'kontor@demo.se', { viewport: { width: 1440, height: 900 } })
  await page.goto('/schema')
  await expect(page.getByRole('link', { name: 'Schema' })).toHaveAttribute('aria-current', 'page')
  const wednesday = wednesdayShown()
  const day = iso(wednesday)
  const label = dayLabel(wednesday)

  await page.locator('.schedule-job', { hasText: '1004' }).first().click()
  const editor = page.locator('.schedule-editor')
  await editor.getByLabel('Tekniker').selectOption({ label: 'Sara' })
  await editor.getByLabel('Dag', { exact: true }).fill(day)
  await editor.getByRole('button', { name: 'Spara' }).click()
  await expect(page.getByText(`1004 är planerad ${label} för Sara.`)).toBeVisible()
  await expect(page.getByRole('cell', { name: `Sara, ${label}` })).toContainText('1004')

  const { work_order: order } = await orderByNumber('1004')
  expect((order as { planned_date?: string | null }).planned_date).toBe(day)

  await page.getByRole('button', { name: `Skicka arbetsordrarna för ${label} till teknikerna` }).click()
  await expect(page.getByText(new RegExp(`Arbetsordrarna för ${label} är skickade till .*Sara \\(1\\)`))).toBeVisible()
  const log = await apiGet<{ details: { document: string; to: string[]; order_number: string } }[]>(
    'admin@demo.se',
    '/audit-log?action=work_order.emailed',
  )
  expect(log.some((entry) => entry.details.order_number === '1004' && entry.details.to.includes('sara@demo.se'))).toBe(true)
  await context.close()
})
