// Server admin › Database & storage (2026-11-16): the database dashboard. The overview (engine, sizes by area and by table,
// databases, health facts, quick links with the way to Maintenance) and no horizontal page scroll. TES-642: one page
// with Overview and Maintenance; no table browser and no row preview. Runs on desktop and at 375 px.
import { test, expect, adminNav } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test('overview: engine, sizes by area, databases, health facts and quick links', async ({ page }) => {
  await page.goto('/admin/instance/database')
  await expect(page.getByRole('heading', { name: 'Database', level: 1 })).toBeVisible()
  const nav = await adminNav(page)
  await expect(nav.getByTestId('admin-nav-database')).toHaveAttribute('aria-current', /page|true/)
  await page.keyboard.press('Escape')
  const o = page.getByTestId('db-overview')
  await expect(o).toHaveAttribute('data-engine', /sqlite|postgres/)
  await expect(page.getByTestId('db-stat-engine-value')).toHaveText(/^(SQLite|PostgreSQL)$/)
  await expect(page.getByTestId('db-stat-documents-value')).toHaveText(/\d/)
  // The bar and its legend.
  await expect(page.getByTestId('db-areas').getByRole('img')).toHaveAttribute('aria-label', /Size by area: .+%/)
  await expect(page.getByTestId('db-areas').locator('li[data-area="content"]')).toContainText(/Content · \d+ tables?/)
  await expect(page.getByTestId('db-database-main')).toHaveAttribute('data-exists', 'true')
  await expect(page.getByTestId('db-health').locator('[data-fact="migrations"]')).toHaveAttribute('data-tone', 'ok')
  await expect(page.getByTestId('db-health').locator('[data-fact="integrity"]')).toBeVisible()
  // Quick links: backups (the e2e server has every module), health, storage and the maintenance commands.
  const links = page.getByTestId('db-quick-links')
  for (const id of ['backup', 'snapshots', 'health', 'storage', 'maintenance']) await expect(links.locator(`[data-quick="${id}"]`), id).toBeVisible()
  await expect(page.getByTestId('db-backup-now')).toBeEnabled()
  await expect(links.getByRole('link', { name: 'Backups' })).toHaveAttribute('href', /\/instance\/backups$/)
  // TES-460: maintenance has its own page (database-maintenance.spec.ts).
  await expect(page.getByTestId('db-maintenance-link')).toHaveAttribute('href', /\/instance\/database\/maintenance$/)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('sizes by table: the largest ten, then every table, without a link to rows', async ({ page }) => {
  await page.goto('/admin/instance/database')
  const list = page.getByTestId('db-table-sizes')
  const rows = list.locator('li[data-table]')
  await expect(rows).toHaveCount(10)
  // Largest first: the bars shrink down the list.
  const widths = await rows.evaluateAll((lis) => lis.map((li) => parseFloat((li.querySelector('[style]') as HTMLElement).style.width)))
  expect(widths).toEqual([...widths].sort((a, b) => b - a))
  await expect(list.getByRole('link')).toHaveCount(0)
  await expect(page.getByText(/To read rows, use (sqlite3|psql) on the server/)).toBeVisible()
  // Keyboard: the toggle shows every table and back.
  const all = page.getByTestId('db-all-tables')
  await expect(all).toHaveAttribute('aria-expanded', 'false')
  await all.focus()
  await page.keyboard.press('Enter')
  await expect(all).toHaveAttribute('aria-expanded', 'true')
  await expect.poll(() => rows.count()).toBeGreaterThan(50)
  await expect(list.locator('li[data-table="users"]')).toContainText(/Identity/)
  await page.keyboard.press('Enter')
  await expect(rows).toHaveCount(10)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('TES-642: the table pages are gone from the Studio and the API', async ({ page, api }) => {
  expect((await api.get('/v1/instance/database/tables')).status()).toBe(404)
  expect((await api.get('/v1/instance/database/tables/users')).status()).toBe(404)
  await page.goto('/admin/instance/database')
  const nav = await adminNav(page)
  await expect(nav.getByRole('link', { name: 'Tables', exact: true })).toHaveCount(0)
})
