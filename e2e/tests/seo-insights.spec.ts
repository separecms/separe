// 0.44 (TES-418): the SEO insights plugin with the mock Search Console (SEPARE_SEO_INSIGHTS_MOCK=1, key "mock"): the
// Search insights page (overview, pages, opportunities, unlinked pages) and the document panel (Search and Links).
// The server side is covered by test/plugin-seo-insights.test.ts. Desktop and 375 px.
import { test, expect, studio, PID, openDocumentMenu } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const PAGE = studio('/plugins/seo-insights/insights')
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

test.beforeAll(async ({ api }) => {
  // TES-517 (C12): the service account key is the server's (Server admin › Plugin settings); the project turns the plugin on.
  // TES-1025: the shared server has more organizations, so the demo's properties are assigned to its own.
  const org = (await (await api.get(`/v1/projects/${PID}`)).json()).project.organizationId
  const owners = ['localhost', 'blog.localhost'].map((host) => `${org} sc-domain:${host}`).join('\n')
  const key = await api.put('/v1/instance/plugins/seo-insights/settings/connection', { data: { values: { serviceAccountKey: 'mock', propertyOwners: owners } } })
  expect(key.status(), await key.text()).toBe(200)
  const put = await api.patch(`/v1/projects/${PID}/plugins`, { data: { plugins: { 'seo-insights': true } } })
  expect(put.status()).toBe(200)
  const s = await api.get(`/plugins/seo-insights/${PID}/status`)
  if (!(await s.json()).syncedAt) {
    const sync = await api.post(`/plugins/seo-insights/${PID}/sync`)
    expect([200, 429]).toContain(sync.status()) // another worker may have refreshed a moment ago
  }
  await expect.poll(async () => (await (await api.get(`/plugins/seo-insights/${PID}/status`)).json()).syncedAt, { timeout: 30_000 }).toBeTruthy()
})

test('the Search insights page: overview, pages, opportunities and unlinked pages', async ({ page }) => {
  await page.goto(PAGE)
  const root = page.getByTestId('seo-insights-page')
  await expect(root.getByRole('heading', { name: 'Search insights', level: 1 })).toBeVisible()
  await expect(root).toContainText('Search Console connected')
  await expect(root.getByText('Clicks', { exact: true }).first()).toBeVisible()
  await expect(root.getByRole('img', { name: /^Daily clicks and impressions: / })).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  await page.getByTestId('seo-insights-tab-pages').click()
  await expect(page).toHaveURL(/tab=pages/)
  const pages = page.getByRole('table', { name: 'Pages' })
  await expect(pages.locator('tbody tr').first()).toBeVisible()
  await page.getByRole('searchbox', { name: 'Search pages and queries' }).fill('blog')
  await expect(page).toHaveURL(/q=blog/)
  await expect(pages.locator('tbody tr[data-url*="/blog"]').first()).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  await page.getByTestId('seo-insights-tab-opportunities').click()
  await page.getByTestId('seo-insights-kind').click()
  await page.getByRole('option', { name: /^Losing clicks/ }).click()
  await expect(page).toHaveURL(/kind=decaying/)
  const ops = page.getByRole('table', { name: 'Opportunities' })
  await expect(ops.locator('tbody tr[data-kind="decaying"]').first()).toBeVisible()
  await expect(ops.locator('tbody tr[data-kind="low-ctr"]')).toHaveCount(0)
  expect(await overflowX(page)).toBeLessThanOrEqual(1)

  await page.getByTestId('seo-insights-tab-links').click()
  await expect(page.getByRole('table', { name: 'Unlinked pages' }).or(page.getByText('Every page has a link to it'))).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})

test('the document panel: search numbers, opportunities and link suggestions', async ({ page }) => {
  await page.goto(studio('/content/post/type-for-long-articles'))
  await openDocumentMenu(page) // TES-792, TES-822: plugin panels are items of the Document panels menu
  await page.getByRole('menuitemcheckbox', { name: /^SEO insights/ }).click()
  const panel = page.getByRole('complementary', { name: 'SEO insights' })
  await expect(panel.getByTestId('seo-insights-panel')).toBeVisible()
  await expect(panel.getByText('Avg. position')).toBeVisible()
  await expect(panel.getByRole('table', { name: 'Top queries, last 28 days' })).toBeVisible()
  await expect(panel.getByRole('heading', { name: 'What to improve' })).toBeVisible()
  await panel.getByRole('tab', { name: 'Links' }).click()
  await expect(panel.getByRole('heading', { name: 'Prominent words' })).toBeVisible()
  await expect(panel.getByTestId('seo-insights-link-from')).toBeVisible()
  expect(await overflowX(page)).toBeLessThanOrEqual(1)
})
