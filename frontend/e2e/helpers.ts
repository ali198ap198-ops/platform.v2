// Shared steps for the end-to-end tests: signing in through the app, and
// reading what the server has through the API, to check that a change was
// made exactly once.
import { expect, request as apiRequest, type Browser, type BrowserContext, type Page } from '@playwright/test'

/** The password of every demo user (backend/create_demo_data.py). */
export const DEMO_PASSWORD = 'Demo1234!'

export const PHONE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }

/** A new browser profile (its own storage, service worker and cookies),
 * signed in as `email` through the sign-in form. */
export async function signIn(
  browser: Browser,
  email: string,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext(options)
  const page = await context.newPage()
  await page.goto('/')
  await page.getByLabel('E-postadress').fill(email)
  await page.getByLabel('Lösenord', { exact: true }).fill(DEMO_PASSWORD)
  await page.getByRole('button', { name: 'Logga in' }).click()
  await expect(page.locator('.topbar')).toBeVisible()
  return { context, page }
}

/** Waits until the service worker has cached the app and controls the page. */
export async function appCachedOnDevice(page: Page): Promise<void> {
  await page.waitForFunction(async () => {
    await navigator.serviceWorker.ready
    return navigator.serviceWorker.controller !== null
  })
}

/** Without a connection, as far as the page and the browser can tell. */
export async function goOffline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true)
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
}

export async function goOnline(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
}

/** The top bar's sync status: hidden when online with nothing waiting. */
export function syncStatus(page: Page) {
  return page.locator('.sync-status')
}

/** GET from the API as `email`, the way the server sees the data. */
export async function apiGet<T>(email: string, path: string): Promise<T> {
  const api = await apiRequest.newContext({ baseURL: 'http://localhost:4173' })
  try {
    const login = await api.post('/api/auth/login', { data: { email, password: DEMO_PASSWORD } })
    expect(login.ok()).toBe(true)
    const { access_token: token } = (await login.json()) as { access_token: string }
    const response = await api.get(`/api${path}`, { headers: { Authorization: `Bearer ${token}` } })
    expect(response.ok(), `GET ${path}`).toBe(true)
    return (await response.json()) as T
  } finally {
    await api.dispose()
  }
}

/** PATCH (or another write) through the API as `email`. */
export async function apiWrite(email: string, method: 'PATCH' | 'POST', path: string, data: unknown): Promise<number> {
  const api = await apiRequest.newContext({ baseURL: 'http://localhost:4173' })
  try {
    const login = await api.post('/api/auth/login', { data: { email, password: DEMO_PASSWORD } })
    const { access_token: token } = (await login.json()) as { access_token: string }
    const response = await api.fetch(`/api${path}`, { method, data, headers: { Authorization: `Bearer ${token}` } })
    return response.status()
  } finally {
    await api.dispose()
  }
}

export type WorkOrder = { id: string; order_number: string; status: string; work_text: string | null }

export type WorkOrderDetail = {
  work_order: WorkOrder & { billed_hours: string | null; invoiced_at: string | null }
  lines: { name: string; quantity: number }[]
  sessions: { started_at: string | null; ended_at: string | null }[]
  charges: { kind: string; quantity: string; note: string | null }[]
  photos: { caption: string | null }[]
  text_versions: { text: string; reason: string }[]
  basis: { total_amount: string }
}

/** The order with `orderNumber`, as the office sees it. */
export async function orderByNumber(orderNumber: string): Promise<WorkOrderDetail> {
  const orders = await apiGet<WorkOrder[]>('kontor@demo.se', '/workshop/work-orders')
  const order = orders.find((each) => each.order_number === orderNumber)
  expect(order, `order ${orderNumber}`).toBeDefined()
  return apiGet<WorkOrderDetail>('kontor@demo.se', `/workshop/work-orders/${order!.id}`)
}

/** A small JPEG made by the browser, as a camera photo stand-in. */
export async function photoFile(page: Page): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const buffer = await page.locator('.topbar').screenshot({ type: 'jpeg' })
  return { name: 'foto.jpg', mimeType: 'image/jpeg', buffer }
}
