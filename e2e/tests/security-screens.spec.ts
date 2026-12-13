// TES-767: Server admin › Security › Sign-ins and Live traffic on the demo's week of the security log. Filters in the
// URL from the top lists, an event's details with its address's counts, the client sheet, the Block dialog's preview,
// blocking and unblocking from the bans sheet, and a probe that arrives live. At desktop width and at 375 px (cards),
// without horizontal scroll. Blocks use documentation addresses only (never the address the tests come from).
import type { Page } from '@playwright/test'
import { test, expect, seeded } from '../support/fixtures.ts'

const SPRAYER = '203.0.113.66' // DEMO_BANNED_IP (src/cli/seed/security.ts)
const SCANNER = '192.0.2.150'
test.describe.configure({ mode: 'serial' }) // the block test changes the server's bans

const noOverflow = async (page: Page) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  expect(overflow, 'horizontal overflow').toBeLessThanOrEqual(1)
}
const row = (page: Page, sel: string) => page.locator(`[data-testid="security-events"] ${sel}:visible`).first()
const detail = (page: Page) => page.locator('[data-testid="event-detail"]:visible').first()

test('sign-ins: summary, a top list as a filter, an event\'s details, the client sheet and the Block preview', async ({ page }) => {
  await page.goto('/admin/instance/traffic/sign-ins?range=7d')
  await expect(page.getByRole('tab', { name: 'Sign-ins', selected: true })).toBeVisible()
  const summary = page.getByTestId('security-summary')
  await expect(summary).toContainText('Unknown account')
  await noOverflow(page)

  // The sprayer tops Addresses; a click filters the list (in the URL), and the chip shows it.
  await summary.getByRole('list', { name: 'Addresses' }).getByText(SPRAYER).first().click()
  await expect(page).toHaveURL(new RegExp(`ip=${SPRAYER.replace(/\./g, '\\.')}`))
  await expect(page.getByTestId('security-filters')).toContainText(SPRAYER)
  const locked = row(page, `[data-ip="${SPRAYER}"][data-result="locked"]`)
  await expect(locked).toBeVisible()
  await expect(page.locator(`[data-testid="security-events"] [data-result="unknown_account"]:visible`).first()).toContainText('Unknown account')

  // Its details: the sentence, the address's counts, and that it is banned now.
  await locked.click({ position: { x: 8, y: 8 } })
  await expect(detail(page)).toContainText('locked')
  await expect(detail(page)).toContainText('Accounts tried')
  await expect(detail(page)).toContainText('Banned now')
  await noOverflow(page)

  // The client sheet: activity, the accounts it tried (with the unknown ones), its ban.
  await locked.getByTestId('event-actions').click()
  await page.getByTestId('action-client').click()
  const sheet = page.getByTestId('client-sheet')
  await expect(sheet).toContainText('admin@example.com')
  await expect(sheet).toContainText('no account')
  await expect(sheet.getByTestId('client-ban').first()).toBeVisible()
  await expect(page).toHaveURL(/client=203\.0\.113\.66/)
  await page.keyboard.press('Escape')
  await expect(sheet).toBeHidden()

  // Block…: a dry-run preview of what the block would have matched in the last 24 hours; Cancel changes nothing.
  await locked.getByTestId('event-actions').click()
  await page.getByTestId('action-block').click()
  const dialog = page.getByTestId('block-dialog')
  await expect(dialog.getByTestId('block-preview')).toBeVisible()
  await expect.poll(async () => Number(await dialog.getByTestId('preview-events').textContent())).toBeGreaterThan(10)
  await noOverflow(page)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()

  // Leave the address out (Alt-click in a top list; here through the URL the chip writes).
  await page.goto(`/admin/instance/traffic/sign-ins?range=7d&not.ip=${SPRAYER}`)
  await expect(page.locator(`[data-testid="security-events"] [data-ip="${SPRAYER}"]:visible`)).toHaveCount(0)
  await expect(row(page, '[data-result="success"]')).toBeVisible()
})

test('live traffic: probes and blocks of the period, block a client, then unblock it from Bans', async ({ page, api }) => {
  // Each project blocks its own client (they run at the same time): the scanner's probe, or a sign-in tool's post.
  const [kind, target] = test.info().project.name === 'mobile' ? ['firewall', '192.0.2.31'] : ['probe', SCANNER]
  // Narrowed to the client: in a full run other specs add enough events to push the demo's rows past the first page.
  await page.goto(`/admin/instance/traffic?live=0&range=7d&ip=${target}`)
  await expect(page.getByRole('heading', { name: 'Live traffic', level: 1 })).toBeVisible()
  const event = row(page, `[data-kind="${kind}"][data-ip="${target}"]`)
  await expect(event).toBeVisible()
  await noOverflow(page)

  // Block it for an hour on the whole server.
  await event.getByTestId('event-actions').click()
  await page.getByTestId('action-block').click()
  const dialog = page.getByTestId('block-dialog')
  await dialog.getByTestId('block-1h').click()
  await dialog.getByTestId('block-confirm').click()
  await expect(dialog).toBeHidden()
  try {
    // Bans: the new one and the demo's sprayer; unblock the new one.
    await page.getByTestId('open-bans').click()
    const bans = page.getByTestId('bans-sheet')
    const item = bans.locator(`[data-testid="ban-item"][data-target="${target}"]`)
    await expect(item).toBeVisible()
    await expect(bans.locator(`[data-testid="ban-item"][data-target="${SPRAYER}"]`)).toBeVisible()
    await noOverflow(page)
    await item.getByTestId('ban-unblock').click()
    await expect(item).toBeHidden()
  } finally {
    await api.post('/v1/instance/firewall/unblock', { data: { target } })
  }
})

test('live traffic: live by default; a probe of a secret path appears as it happens', async ({ page, playwright }) => {
  await page.goto('/admin/instance/traffic')
  await expect(page.getByTestId('security-live')).toBeVisible()
  await expect(page.getByTestId('security-live-toggle')).toBeChecked()
  // An anonymous scanner asks for a secret file (a 404 for everyone; the log records it as a probe).
  const path = `/.env.e2e${Date.now().toString(36)}`
  const anon = await playwright.request.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  expect((await anon.get(path)).status()).toBe(404)
  await anon.dispose()
  await page.mouse.move(0, 0) // not over the list: pointing at it pauses the feed
  await expect(page.locator('[data-testid="security-live"]').getByText(path).filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 })
  await noOverflow(page)
})

test('security screens: instance admins only; the API refuses others', async ({ playwright }) => {
  const anon = await playwright.request.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] } })
  for (const path of ['/v1/instance/security/sign-ins', '/v1/instance/firewall/traffic', '/v1/instance/security/clients/203.0.113.66']) {
    const r = await anon.get(path)
    expect(r.status()).toBe(401)
  }
  await anon.dispose()
})
