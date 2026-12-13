// TES-460 (0.79): Server admin › Database & storage › Maintenance. The actions of both databases, a light check through the shadcn
// confirmation, a heavy action (rebuild indexes) through the shared step-up dialog with the password, the last run and
// the recent runs, the commands for the server, and no horizontal page scroll. Desktop and 375 px. The runs use
// analytics.db (SQLite on every engine), so the specs on Postgres exercise the same path; one action runs at a time
// per server, so each run first waits until nothing runs (the desktop and phone projects share the seeded server).
import { test, expect, adminNav, servers } from '../support/fixtures.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const M = '/v1/instance/database/maintenance'

/** Wait until no maintenance action runs on the server. */
async function idle(api: APIRequestContext) {
  await expect.poll(async () => (await (await api.get(M)).json()).running, { timeout: 60_000 }).toBeNull()
}

test('the actions of both databases, a check and a heavy rebuild with "Confirm it\'s you"', async ({ page, api }) => {
  await page.goto('/admin/instance/database/maintenance')
  await expect(page.getByRole('heading', { name: 'Maintenance', level: 1 })).toBeVisible()
  const nav = await adminNav(page)
  await expect(nav.getByTestId('admin-nav-database')).toHaveAttribute('aria-current', /page|true/)
  await page.keyboard.press('Escape')
  const root = page.getByTestId('db-maintenance-page')
  await expect(root).toHaveAttribute('data-engine', /sqlite|postgres/)
  const engine = await root.getAttribute('data-engine')
  const main = page.getByTestId('db-maintenance-target-main')
  const analytics = page.getByTestId('db-maintenance-target-analytics')
  await expect(main).toHaveAttribute('data-exists', 'true')
  // The main database's actions follow its engine; heavy ones are marked.
  const mainIds = await main.locator('li[data-action]').evaluateAll((els) => els.map((e) => e.getAttribute('data-action')))
  expect(mainIds).toEqual(engine === 'sqlite' ? ['optimize', 'analyze', 'quick-check', 'integrity-check', 'incremental-vacuum', 'vacuum', 'reindex'] : ['analyze', 'vacuum', 'integrity-check', 'reindex', 'vacuum-full'])
  await expect(main.locator('li[data-heavy="true"]')).toHaveCount(2)
  // The seeded server has recorded requests, so analytics.db exists; it has no incremental auto-vacuum, and says so.
  await expect(analytics).toHaveAttribute('data-exists', 'true')
  await expect(analytics.locator('li[data-action="incremental-vacuum"] [data-testid="db-maintenance-unavailable"]')).toHaveAttribute('data-code', 'maintenance_unavailable')
  await expect(analytics.getByTestId('db-maintenance-run-incremental-vacuum')).toBeDisabled()

  // A light check: the shadcn confirmation names what it locks and how long it takes.
  await idle(api)
  await analytics.getByTestId('db-maintenance-run-quick-check').click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm).toContainText('Locks:')
  await expect(confirm).toContainText(/Takes: about \d+ s/)
  await confirm.getByRole('button', { name: 'Run the check' }).click()
  await expect(analytics.locator('li[data-action="quick-check"] [data-testid="db-maintenance-last"]')).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
  await expect(analytics.locator('li[data-action="quick-check"]')).toContainText('Quick check passed')

  // A heavy action: the step-up dialog with the warning, then the password.
  await idle(api)
  await analytics.getByTestId('db-maintenance-run-reindex').click()
  const stepUp = page.getByTestId('reauth-dialog')
  await expect(stepUp).toContainText('Rebuild indexes')
  await expect(stepUp.getByTestId('db-maintenance-warning')).toBeVisible()
  // What waits while it runs: for analytics.db, only the request statistics (TES-460 review).
  await expect(stepUp.getByTestId('db-maintenance-pauses')).toContainText('Request statistics are kept in memory')
  await stepUp.getByLabel('Your password').fill(servers.seeded.admin!.password)
  await page.getByTestId('reauth-confirm').click()
  await expect(stepUp).toBeHidden()
  await expect(analytics.locator('li[data-action="reindex"] [data-testid="db-maintenance-last"]')).toHaveAttribute('data-status', 'ok', { timeout: 30_000 })
  await expect(analytics.locator('li[data-action="reindex"]')).toContainText(/Indexes rebuilt for \d+ tables?/)

  // Recent runs and the commands for the server.
  await expect(page.getByTestId('db-maintenance-recent').locator('li[data-status="ok"]').first()).toBeVisible()
  await page.getByTestId('db-maintenance-cli-toggle').click()
  await expect(page.getByTestId('db-maintenance-cli')).toContainText('separe-server database check --quick --database analytics')
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('Overview › Quick links › Maintenance opens the page', async ({ page }) => {
  await page.goto('/admin/instance/database')
  await page.getByTestId('db-maintenance-link').click()
  await expect(page).toHaveURL(/\/admin\/instance\/database\/maintenance$/)
  await expect(page.getByTestId('db-maintenance-page')).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('loading and error states', async ({ page }) => {
  // A slow answer shows the skeleton; a failed one the error with Try again.
  let fail = true
  await page.route('**/v1/instance/database/maintenance', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    await new Promise((r) => setTimeout(r, 400))
    return fail ? route.fulfill({ status: 500, json: { error: { code: 'internal_error', message: 'Internal server error' } } }) : route.continue()
  })
  await page.goto('/admin/instance/database/maintenance')
  await expect(page.getByTestId('db-maintenance-loading')).toBeVisible()
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 15_000 })
  fail = false
  await page.getByRole('button', { name: 'Try again' }).click()
  await expect(page.getByTestId('db-maintenance-page')).toBeVisible()
})
