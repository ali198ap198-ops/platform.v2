// Lägg upp lagret: the warehouse reads in its own stock list and the office
// a list of machines whose owner does not exist yet. The app suggests the
// columns, checks the whole file and saves only when asked.
import { expect, test } from '@playwright/test'
import { apiGet, signIn } from './helpers.ts'

const csv = (...lines: string[]) => Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf-8')

test('lagret läser in en egen lagerlista med startsaldo', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'lager@demo.se', { viewport: { width: 1280, height: 900 } })
  await page.getByRole('link', { name: 'Lägg upp lagret' }).first().click()
  await expect(page.getByRole('heading', { name: 'Lägg upp lagret' })).toBeVisible()

  await page.getByLabel('Välj fil').setInputFiles({
    name: 'lager.csv',
    mimeType: 'text/csv',
    buffer: csv(
      'Artikelnummer;Benämning;Enhet;Utpris;Lagersaldo;Beställningspunkt',
      'E2E-OL-1;Hydraulolja 46;l;65,00;40;10',
      'E2E-FI-2;Luftfilter;st;tolv;3;1',
    ),
  })
  // The columns are suggested from the headers.
  await expect(page.getByLabel('Artikelnummer')).toHaveValue('Artikelnummer')
  await expect(page.getByLabel('Saldo', { exact: true })).toHaveValue('Lagersaldo')
  // A price that is no number stops the whole file.
  await expect(page.getByText('Rad 3, Pris (utpris) (kolumn Utpris): är inget tal: tolv.')).toBeVisible()
  await expect(page.getByRole('button', { name: /Lägg in/ })).toBeDisabled()

  await page.getByLabel('Välj fil').setInputFiles({
    name: 'lager.csv',
    mimeType: 'text/csv',
    buffer: csv(
      'Artikelnummer;Benämning;Enhet;Utpris;Lagersaldo;Beställningspunkt',
      'E2E-OL-1;Hydraulolja 46;l;65,00;40;10',
      'E2E-FI-2;Luftfilter;st;120;3;1',
    ),
  })
  await expect(page.getByText('2 nya artiklar.')).toBeVisible()
  await expect(page.getByText('2 nya artiklar får startsaldo på huvudlagret.')).toBeVisible()
  await page.getByRole('button', { name: 'Lägg in 2 artiklar' }).click()
  await expect(page.getByRole('heading', { name: /Klart! 2 nya artiklar/ })).toBeVisible()

  const parts = await apiGet<{ article_number: string; min_level: string | number | null }[]>(
    'admin@demo.se',
    '/workshop/parts',
  )
  const oil = parts.find((part) => part.article_number === 'E2E-OL-1')
  expect(Number(oil?.min_level)).toBe(10)
  await page.getByRole('link', { name: 'Till artiklarna' }).click()
  await expect(page).toHaveURL(/\/lager\/artiklar/)
  await context.close()
})

test('kontoret läser in maskiner och ny ägare skapas', async ({ browser }) => {
  const { context, page } = await signIn(browser, 'kontor@demo.se', { viewport: { width: 1280, height: 900 } })
  await page.goto('/maskiner')
  await page.getByRole('link', { name: 'Läs in från fil' }).click()
  await expect(page).toHaveURL(/\/lagg-upp\?lista=machines/)

  await page.getByLabel('Välj fil').setInputFiles({
    name: 'maskiner.xlsx.csv',
    mimeType: 'text/csv',
    buffer: csv('Kund,Fabrikat,Modell,Reg.nr,Årsmodell', 'E2E Grävtjänst AB,Volvo,EC220E,E2E123,2020'),
  })
  await expect(page.getByRole('radio', { name: 'Maskiner' })).toBeChecked()
  await expect(page.getByText('1 ny maskin.')).toBeVisible()
  await expect(page.getByText('Ny kund läggs till som ägare: E2E Grävtjänst AB.')).toBeVisible()
  await page.getByRole('button', { name: 'Lägg in 1 maskin' }).click()
  await page.getByRole('link', { name: 'Till maskinerna' }).click()
  await page.getByLabel('Sök maskin').fill('E2E123')
  await expect(page.getByText('Volvo EC220E')).toBeVisible()
  await expect(page.getByRole('link', { name: 'E2E Grävtjänst AB' })).toBeVisible()
  await context.close()
})
