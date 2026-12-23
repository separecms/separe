// Organization settings › Sign-ins and the alert on failed sign-ins, on the demo's week of the security log. An
// organization administrator who is no server administrator opens the alert from the Inbox and lands on the filtered
// list, reads why a colleague could not sign in, and filters by person and result; addresses are shortened. A developer
// of the organization has no such page. A server administrator changes the alert's thresholds in the settings of
// Server admin › Sign-ins, and an alert's link there names the account. Desktop only.
import type { Browser, Page } from '@playwright/test'
import { test, expect, seeded, PID } from '../support/fixtures.ts'

const ATTACKER = '203.0.113.66' // DEMO_BANNED_IP (src/cli/seed/security.ts)
const table = (page: Page) => page.getByTestId('org-sign-ins-table')
const rows = (page: Page, result: string) => table(page).locator(`tr[data-result="${result}"]:visible`)

async function signIn(browser: Browser, email: string): Promise<{ page: Page; oid: string }> {
  const { viewport } = test.info().project.use
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport })
  const r = await ctx.request.post('/v1/auth/login', { data: { email, password: 'demo' } })
  expect(r.ok(), `sign in as ${email}`).toBeTruthy()
  const orgs = (await (await ctx.request.get('/v1/organizations')).json()).organizations as { id: string; slug: string }[]
  return { page: await ctx.newPage(), oid: orgs.find((o) => o.slug === 'demo')!.id }
}

test('an organization administrator follows the alert, and finds out why a colleague cannot sign in', async ({ browser }) => {
  const { page, oid } = await signIn(browser, 'henrik@example.com')
  await page.goto(`/admin/p/${PID}/production/inbox?tab=updates`)
  await page.getByRole('link', { name: /16 failed sign-ins against sam@example\.com/ }).click()
  await expect(page).toHaveURL(new RegExp(`/organizations/${oid}/settings/sign-ins\\?.*result=failed`))
  await expect(rows(page, 'locked')).toContainText('Sam Okafor')
  await expect(rows(page, 'locked')).toContainText('Wait 15 minutes, then try again')
  await expect(page.getByTestId('sign-ins-person')).toContainText('Sam Okafor')
  await expect(page.getByTestId('sign-ins-result')).toContainText('Failed only')
  await expect(page.getByTestId('org-sign-ins')).not.toContainText(ATTACKER)
  await expect(rows(page, 'locked')).toContainText('203.0.113.0')

  // From Members: a person's own sign-ins, in the last 7 days.
  await page.goto(`/admin/organizations/${oid}/settings/members`)
  await page.getByTestId('org-member-mira@example.com').getByRole('button', { name: /^Actions for/ }).click()
  await page.getByRole('menuitem', { name: 'Sign-ins' }).click()
  await expect(page.getByTestId('sign-ins-person')).toContainText('Mira Novak')
  await expect(rows(page, 'two_factor')).toContainText('Only the code was wrong')
  // Other specs sign her in too: the seeded row, not the newest one.
  await expect(rows(page, 'success').filter({ hasText: 'Safari on iOS' }).first()).toBeVisible()
  await expect(table(page).locator('[data-user]:not([data-user="mira@example.com"])')).toHaveCount(0)

  // Another person and the result, with the keyboard; somebody without failures, then no filter.
  await page.getByTestId('sign-ins-person').press('Enter')
  await page.getByPlaceholder('Search people').fill('lena')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('sign-ins-person')).toContainText('Lena Brandt')
  await page.getByTestId('sign-ins-result').click()
  await page.getByRole('option', { name: 'Failed only' }).click()
  await expect(table(page)).toContainText('No failed attempts in this period')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(rows(page, 'success').first()).toBeVisible()
  await expect(page).not.toHaveURL(/user=|result=/)
  // Attempts on addresses without an account are the server's business.
  await expect(page.getByTestId('org-sign-ins')).not.toContainText('Unknown account')
  const wide = await page.evaluate(() => { const t = document.querySelector('[data-testid="org-sign-ins-table"] table')!; return t.scrollWidth - t.parentElement!.clientWidth })
  expect(wide, 'the whole table fits').toBeLessThanOrEqual(1)
  await page.context().close()
})

test('a developer of the organization has no Sign-ins page', async ({ browser }) => {
  const { page, oid } = await signIn(browser, 'sam@example.com')
  await page.goto(`/admin/organizations/${oid}/settings/sign-ins`)
  await expect(page.getByTestId('org-settings-page')).toBeVisible()
  await expect(page.getByTestId('org-sign-ins')).toHaveCount(0)
  await expect(page.getByTestId('org-section-sign-ins')).toHaveCount(0)
  expect((await page.request.get(`/v1/organizations/${oid}/sign-ins`)).status()).toBe(403)
  await page.context().close()
})

test('the alert\'s thresholds: saved, checked and switched off in the settings of Sign-ins', async ({ page }) => {
  const users = (await (await page.request.get('/v1/instance/users?q=sam@example.com')).json()).users as { id: string }[]
  await page.goto(`/admin/instance/traffic/sign-ins?range=7d&action=auth.login_failed&user=${users[0].id}`)
  await expect(page.getByTestId('filter-chip-user')).toContainText('sam@example.com')
  await expect(page.getByTestId('filter-chip-action')).toContainText('failed sign-in')

  await page.getByTestId('security-settings').click()
  const account = page.getByLabel('Against one account')
  await expect(account).toHaveValue('15')
  await account.fill('2')
  await expect(page.getByRole('alert')).toContainText('A whole number from 3 to 1,000')
  await account.fill('25')
  await account.press('Enter')
  await expect(page.getByText('Security log settings saved').first()).toBeVisible()
  await page.reload()
  await page.getByTestId('security-settings').click()
  await expect(account).toHaveValue('25')
  await account.fill('15')
  await account.press('Tab')
  await expect.poll(async () => (await (await page.request.get('/v1/instance/security/settings')).json()).settings.alertAccountFailures).toBe(15)
  const on = page.getByTestId('alerts-switch')
  await on.click()
  await expect(account).toHaveCount(0)
  await on.click()
  await expect(account).toHaveValue('15')
})
