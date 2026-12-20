// TES-358: Analytics › Queries (0.32; was Settings › Traffic › Queries) on the seeded demo (two weeks of synthetic history): the sortable list with
// presets, search and keyboard navigation, a query's detail page (charts, recommendations, errors, recent runs) and
// "Open in Query playground"; the list and the detail at 375 px without horizontal scroll.
import { test, expect, studio } from '../support/fixtures.ts'
import type { Page } from '@playwright/test'

const rowLinks = (page: Page) => page.getByRole('link', { name: /^Query [0-9a-f]{16}:/ })

test('query list: presets, sortable columns, search, keyboard, and the detail page', async ({ page }) => {
  await page.goto(studio('/analytics/queries?range=7d'))
  const table = page.getByRole('table', { name: 'Queries' })
  await expect(table).toBeVisible()
  await expect(table.getByRole('columnheader', { name: /Runs/ })).toHaveAttribute('aria-sort', 'descending')

  // Presets are sorts (and filters) in the URL; a column header sorts, a second click reverses.
  await page.getByRole('radio', { name: 'Slowest' }).click()
  await expect(page).toHaveURL(/sort=p95/)
  const p95 = table.getByRole('columnheader', { name: /p95/ })
  await expect(p95).toHaveAttribute('aria-sort', 'descending')
  await p95.getByRole('button').click()
  await expect(p95).toHaveAttribute('aria-sort', 'ascending')
  await expect(page).toHaveURL(/order=asc/)
  await table.getByRole('columnheader', { name: /Cache/ }).getByRole('button').click()
  await expect(page).toHaveURL(/sort=cache/)

  // Search narrows the list (and lives in the URL).
  // (0.31: not an exact count: other specs and the SEO plugin's own site-settings reads share this server's analytics.)
  // TES-724: count once the list has loaded (a busy server answers after the sorts above; the count was 0 then).
  await expect(rowLinks(page).first()).toBeVisible()
  const all = await rowLinks(page).count()
  await page.getByLabel('Search requests').fill('navigation') // 0.32: the shared search box searches the query text here
  await expect(page).toHaveURL(/q=navigation/)
  await expect(rowLinks(page).first()).toBeVisible()
  await expect.poll(() => rowLinks(page).count()).toBeLessThan(all)
  // TES-367: everywhere (text, fingerprint, the requests) or the query text only, in the URL.
  const everywhere = await rowLinks(page).count()
  await page.getByRole('radio', { name: 'Query text' }).click()
  await expect(page).toHaveURL(/searchIn=text/)
  await expect(rowLinks(page).first()).toBeVisible()
  await expect.poll(() => rowLinks(page).count()).toBeLessThanOrEqual(everywhere)
  await page.getByRole('radio', { name: 'Everywhere' }).click()
  await expect(page).not.toHaveURL(/searchIn=/)
  await page.getByRole('button', { name: 'Clear all' }).click()
  await expect(rowLinks(page).nth(3)).toBeVisible()

  // Keyboard: arrows move between rows (the selection is in the URL), → shows the formatted query.
  await page.getByRole('radio', { name: 'Frequent' }).click()
  // The preset refetches and re-sorts the list; focus a row only once that is done, or the re-render drops the focus.
  // aria-busy can still be false before the refetch starts (a loaded machine), so focus again until it holds.
  await expect(page.locator('table[aria-busy="true"]')).toHaveCount(0)
  await expect(async () => {
    await rowLinks(page).first().focus()
    await expect(rowLinks(page).first()).toBeFocused({ timeout: 500 })
  }).toPass({ timeout: 10_000 })
  await page.keyboard.press('ArrowDown')
  await expect(rowLinks(page).nth(1)).toBeFocused()
  await expect(page).toHaveURL(/sel=/)
  await page.keyboard.press('ArrowRight')
  await expect(table.getByRole('button', { name: 'Hide the full query' })).toBeVisible()
  await expect(table.getByLabel(/^Query [0-9a-f]{16}, formatted$/)).toBeVisible()

  // Failing: the demo agent's unfinished query; Enter opens its detail page.
  await page.getByRole('radio', { name: 'Failing' }).click()
  await expect(page).toHaveURL(/failing=1/)
  await page.getByLabel('Search requests').fill('$since')
  await expect(page).toHaveURL(/q=%24since|q=\$since/)
  const failing = rowLinks(page)
  await expect(failing).toHaveCount(1)
  await failing.focus()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/analytics\/queries\/[0-9a-f]{16}\?/)
  const detail = page.getByTestId('query-detail')
  await expect(detail.getByRole('heading', { name: /^Query [0-9a-f]{16}$/ })).toBeVisible()
  await expect(detail.getByRole('img', { name: 'Runs and errors over time' })).toBeVisible()
  await expect(detail.getByRole('img', { name: 'Query latency over time' })).toBeVisible()
  await expect(detail.getByRole('list', { name: 'Recommendations' }).getByText('The query does not parse')).toBeVisible()
  await expect(detail.getByRole('list', { name: 'Errors' }).getByText('query_parse_error')).toBeVisible()
  await expect(detail.getByRole('list', { name: 'Recent runs' }).getByRole('link').first()).toBeVisible()
  await expect(detail.getByRole('list', { name: 'Who ran it' })).toBeVisible()
  // The query text: formatted by default, the fingerprint view on request.
  await detail.getByRole('radio', { name: 'Fingerprint' }).click()
  await expect(detail.getByLabel('Query fingerprint')).toContainText('$since')

  // Back to the list keeps the filters and selects the row.
  await detail.getByRole('link', { name: 'All queries' }).click()
  await expect(page).toHaveURL(/failing=1.*sel=|sel=.*failing=1/)
  await page.getByRole('button', { name: 'Clear all' }).click()

  // A healthy, frequent query: recommendations or "No recommendations", and the playground opens with the query.
  await page.getByRole('radio', { name: 'Frequent' }).click()
  await rowLinks(page).first().click()
  await expect(page.getByTestId('query-detail')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Recommendations' }).or(page.getByText('No recommendations'))).toBeVisible()
  await page.getByRole('link', { name: 'Open in Query playground' }).click()
  await expect(page).toHaveURL(/\/production\/query\?query=/)
})

test('query list and detail fit a 375 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const overflow = () => page.evaluate(() => {
    let box = (document.querySelector('[data-testid="analytics-page"]') as HTMLElement).parentElement
    while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement
    const scroller = box ?? document.documentElement
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, scroller.scrollWidth - scroller.clientWidth)
  })
  await page.goto(studio('/analytics/queries?range=7d'))
  await expect(page.getByRole('table', { name: 'Queries' })).toBeVisible() // 0.32: the shared table; less important columns hide
  await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0)
  expect(await overflow(), 'list').toBeLessThanOrEqual(1)
  await rowLinks(page).first().click()
  await expect(page.getByTestId('query-detail')).toBeVisible()
  await expect(page.getByRole('img', { name: 'Query latency over time' })).toBeVisible()
  await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0)
  expect(await overflow(), 'detail').toBeLessThanOrEqual(1)
})
