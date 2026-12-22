// TES-941: Server admin › Message log on the demo's sample week (src/cli/seed/message-log.ts): the tiles, the chart, the
// places with failures and the errors; a click on a place and on Failed filters the page and the address; a failed email
// and a failed channel message open on their own pages with their error, and the back link keeps the filters; the empty
// state clears the filters; nobody but an instance admin reads it. Desktop width.
import { test, expect, adminApi, seeded } from '../support/fixtures.ts'

const LIST = '/admin/instance/messages'

test('message log: numbers, the project that fails most, a failed email', async ({ page }) => {
  await page.goto('/admin/instance/health')
  await page.getByTestId('admin-nav-messages').click()
  const log = page.getByTestId('message-log')
  await expect(log).toHaveAttribute('data-state', 'ready')
  await expect(page.getByTestId('message-tiles')).toContainText('Failure rate')
  await expect(page.getByTestId('message-chart')).toHaveAttribute('data-unit', 'day')
  await expect(page.getByTestId('message-errors')).toContainText('Sender address is not verified')

  const first = page.getByTestId('message-places').getByRole('button').first()
  await expect(first).toContainText('Shop content')
  await first.click()
  await expect(page).toHaveURL(/[?&]project=/)
  await page.getByTestId('message-tiles').getByRole('button', { name: /Failed/ }).click()
  await expect(page).toHaveURL(/[?&]status=failed/)
  const rows = page.getByTestId('message-list').locator('tr[data-message]')
  await expect(rows.first()).toContainText('Your order #')
  await expect(page.getByTestId('message-list').locator('tr[data-message]:not([data-status="failed"])')).toHaveCount(0)

  await rows.first().getByRole('link').first().click()
  const email = page.getByTestId('email-message')
  await expect(email).toHaveAttribute('data-state', 'ready')
  await expect(email.getByTestId('email-error')).toContainText('Verify the sending domain')
  await expect(email.getByTestId('message-project').getByRole('link', { name: 'Shop content' })).toBeVisible()
  await expect(email.getByTestId('message-organization').getByRole('link')).toBeVisible()
  await expect(email.getByTestId('email-resend')).toHaveCount(0) // no body is kept, so there is nothing to send again
  await email.getByTestId('email-back').click()
  await expect(page).toHaveURL(/[?&]status=failed/)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})

test('message log: a failed channel message, the empty state, an unknown id', async ({ page }) => {
  await page.goto(`${LIST}?project=${seeded.organizations!.acme!.projectId}&status=failed`)
  const row = page.getByTestId('message-list').locator('tr[data-kind="channel"]')
  await expect(row).toContainText('Published: Autumn offer')
  await row.getByRole('link').first().click()
  const message = page.getByTestId('message-detail')
  await expect(message).toHaveAttribute('data-state', 'ready')
  await expect(message.getByTestId('message-error')).toContainText('503')
  await expect(message.getByTestId('message-send-again')).toBeVisible()
  await expect(message.getByTestId('email-timeline-entry').last()).toContainText('Failed')
  await expect(message).not.toContainText('hooks.example.com')

  await page.goto(`${LIST}?q=nothing-has-this-text`)
  const empty = page.getByTestId('message-log-empty')
  await expect(empty).toContainText('No messages match these filters')
  await empty.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page).toHaveURL(new RegExp(`${LIST}$`))
  await expect(page.getByTestId('message-list').locator('tr[data-message]').first()).toBeVisible()

  await page.goto(`${LIST}/eml_no_such_message`)
  await expect(page.getByTestId('message-detail')).toHaveAttribute('data-state', 'not-found')
})

test('message log: an organization administrator is refused', async ({ playwright }) => {
  const acme = seeded.organizations!.acme!.admin
  const api = await playwright.request.newContext({ baseURL: seeded.url })
  expect((await api.post('/v1/auth/login', { data: acme })).ok()).toBe(true)
  for (const path of ['', '/stats']) expect((await api.get(`/v1/instance/messages${path}`)).status()).toBe(403)
  await api.dispose()
  const admin = await adminApi()
  expect((await admin.get('/v1/instance/messages')).status()).toBe(200)
  await admin.dispose()
})
