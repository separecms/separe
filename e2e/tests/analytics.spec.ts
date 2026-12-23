// WS-N, 0.32 (TES-362, TES-363): the project's Analytics page (Developer tools; it was Settings › Traffic) on the seeded
// demo (two weeks of synthetic history): the overview, filters in the URL shared by every
// tab, the shared paged table, exports of exactly the view, usage, the settings page, the dashboard card, and no
// horizontal scroll at 375 px. TES-517 (0.70): four tabs; Requests has Group by (it absorbed Explore, Endpoints, Sources
// and Agents) and the Live toggle; the alert rules are a section of the settings page.
import { test, expect, studio, PID, uid, sidebarTool } from '../support/fixtures.ts'
import type { APIRequestContext, Page } from '@playwright/test'

const noOverflow = (page: Page) => page.evaluate(() => {
  let box = (document.querySelector('[data-testid="analytics-page"]') as HTMLElement).parentElement
  while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement
  const scroller = box ?? document.documentElement
  return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, scroller.scrollWidth - scroller.clientWidth)
})

/** Requests from a "website" with a tag and a client, so the grouped views have something of this test's own. */
async function traffic(api: APIRequestContext, tag: string, n = 3) {
  for (let i = 0; i < n; i++) {
    const res = await api.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "post"])')}&tag=${tag}`, { headers: { 'x-separe-client': 'separe-js/0.32.0' } })
    expect(res.ok()).toBeTruthy()
  }
}

test('analytics: the Developer page and the overview', async ({ page }) => {
  await page.goto(studio('/analytics?range=7d'))
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true, level: 1 })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Requests over time', exact: true })).toBeVisible()
  await expect(page.getByRole('img', { name: 'Latency percentiles over time', exact: true })).toBeVisible()
  await expect(page.getByLabel('Health').getByText('p95 latency')).toBeVisible()
  // The page's own list (the sidebar has an Insights section too).
  await expect(page.getByTestId('analytics-page').getByRole('list', { name: 'Insights' })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Recent errors' })).toBeVisible()
  await expect(await sidebarTool(page, 'analytics')).toHaveAttribute('aria-current', 'page') // TES-822: in More for an admin
  await page.keyboard.press('Escape')
})

test('analytics: filters in the URL, shared by every tab, with chips, period, compare and clear all', async ({ page }) => {
  await page.goto(studio('/analytics/requests?range=7d&groupBy=route'))
  await expect(page.getByRole('table', { name: 'Requests by endpoint' }).locator('tbody tr').first()).toBeVisible()
  // Add a filter from the menu: a method from the suggestions.
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Method/ }).click()
  await page.getByRole('option', { name: /^GET/ }).click()
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/method=GET/)
  await expect(page.getByTestId('filter-chip-method')).toContainText('GET')
  // Exclude a status class from the URL; the period and the comparison from the bar.
  await page.goto(studio('/analytics/queries?range=7d&method=GET&not.status=5xx'))
  await expect(page.getByTestId('filter-chip-status')).toContainText('is not')
  await page.getByTestId('period-picker').click()
  await page.getByRole('option', { name: 'Last 30 days' }).click()
  await expect(page).toHaveURL(/range=30d/)
  await page.getByRole('combobox', { name: 'Compare with' }).click()
  await page.getByRole('option', { name: 'Previous period' }).click()
  await expect(page).toHaveURL(/compare=previous/)
  // Another tab keeps every filter; its rows match.
  await page.getByRole('tab', { name: 'Requests' }).click()
  await expect(page).toHaveURL(/\/analytics\/requests\?.*method=GET/)
  await expect(page).toHaveURL(/not\.status=5xx/)
  const rows = page.getByRole('table', { name: 'Requests' }).locator('tbody tr[data-status]')
  await expect(rows.first()).toBeVisible()
  expect(await rows.evaluateAll((els) => els.every((e) => Number(e.getAttribute('data-status')) < 500))).toBe(true)
  // A click on a value filters (drill-down); Clear all removes every filter but keeps the period.
  await page.getByRole('button', { name: 'Clear all' }).click()
  await expect(page).not.toHaveURL(/method=|status=/)
  await expect(page).toHaveURL(/range=30d/)
})

test('analytics: the shared table pages on the server and keeps the page in the URL', async ({ page }) => {
  await page.goto(studio('/analytics/requests?range=7d&pageSize=25'))
  const table = page.getByRole('table', { name: 'Requests' })
  await expect(table.locator('tbody tr[data-id]')).toHaveCount(25)
  const pager = page.getByRole('navigation', { name: 'Pagination' })
  await expect(pager).toContainText(/1–25 of [\d,]+ requests/)
  const first = await table.locator('tbody tr[data-id]').first().getAttribute('data-id')
  await pager.getByRole('button', { name: 'Next page' }).click()
  await expect(page).toHaveURL(/page=2/)
  await expect(pager).toContainText(/26–50 of/)
  await expect(table.locator('tbody tr[data-id]').first()).not.toHaveAttribute('data-id', first!)
  await pager.getByRole('button', { name: 'Last page' }).click()
  await expect(pager.getByRole('button', { name: 'Next page' })).toBeDisabled()
  await pager.getByRole('button', { name: 'First page' }).click()
  await expect(page).not.toHaveURL(/page=/)
  // A sortable header sorts on the server, a second click reverses.
  const duration = table.getByRole('columnheader', { name: /Duration/ })
  await duration.getByRole('button').click()
  await expect(page).toHaveURL(/sort=ms/)
  await expect(duration).toHaveAttribute('aria-sort', 'descending')
  await duration.getByRole('button').click()
  await expect(page).toHaveURL(/order=asc/)
})

test('analytics: a request\'s address filters the log, opens in Live traffic and offers a block of its network (TES-767)', async ({ page }) => {
  await page.goto(studio('/analytics/requests?range=7d&pageSize=25'))
  const table = page.getByRole('table', { name: 'Requests' })
  const menu = table.getByTestId('address-menu').first()
  await expect(menu).toBeVisible()
  const ip = (await menu.textContent())!.trim()
  // Show only this address: the ip dimension of the request log, in the URL.
  await menu.click()
  await page.getByRole('menuitem', { name: 'Show only this address' }).click()
  await expect(page).toHaveURL(new RegExp(`ip=${encodeURIComponent(ip).replace(/\./g, '\\.')}`))
  await expect(table.locator('tbody tr[data-id]').first()).toBeVisible()
  // The demo keeps addresses truncated, so the menu offers the network; Block… opens the shared dialog with it.
  await table.getByTestId('address-menu').first().click()
  await expect(page.getByRole('menuitem', { name: 'Block its network…' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Block its network…' }).click()
  const dialog = page.getByTestId('block-dialog')
  await expect(dialog).toContainText(`${ip}/`)
  await expect(dialog.getByTestId('block-preview')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  // Open in Live traffic: the network's last 24 hours there.
  await table.getByTestId('address-menu').first().click()
  await page.getByTestId('open-live-traffic').click()
  await expect(page).toHaveURL(/\/instance\/traffic\?.*ip=/)
  await expect(page.getByRole('heading', { name: 'Live traffic', level: 1 })).toBeVisible()
  await expect(page.getByTestId('security-filters')).toContainText(`${ip}/`)
})

test('analytics: export downloads every row of exactly the view', async ({ page }) => {
  await page.goto(studio('/analytics/requests?range=7d&method=GET&status=2xx'))
  await expect(page.getByRole('table', { name: 'Requests' }).locator('tbody tr[data-id]').first()).toBeVisible()
  await page.getByTestId('export-menu').click()
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-csv').click()])
  expect(csv.suggestedFilename()).toMatch(/requests.*\.csv$/)
  const text = await (await csv.createReadStream()).toArray().then((b) => Buffer.concat(b).toString('utf8'))
  const [header, ...lines] = text.trim().split('\n')
  expect(header).toContain('method')
  expect(lines.length).toBeGreaterThan(0)
  // The menu closes after the first download; reopen it only once it is closed, and click the item once it shows
  // (under a full e2e run a click during the closing animation toggled the menu shut again).
  await expect(page.getByTestId('export-csv')).toBeHidden()
  await page.getByTestId('export-menu').click()
  await expect(page.getByTestId('export-json')).toBeVisible()
  const [json] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-json').click()])
  const body = JSON.parse(await (await json.createReadStream()).toArray().then((b) => Buffer.concat(b).toString('utf8')))
  expect(body.filters).toMatchObject({ method: expect.anything(), status: expect.anything() })
  expect(body.items.every((r: { method: string; status: number }) => r.method === 'GET' && r.status < 300)).toBe(true)
})

test('analytics: the tab bar is Overview, Requests, Queries, Media, Usage and Settings; removed tabs open the overview', async ({ page }) => {
  await page.goto(studio('/analytics?range=7d'))
  const tabs = page.getByRole('tablist', { name: 'Analytics views' }).getByRole('tab')
  await expect(tabs).toHaveText(['Overview', 'Requests', 'Queries', 'Media', 'Usage', 'Settings']) // TES-824: Settings is the last tab
  for (const old of ['live', 'explore', 'endpoints', 'sources', 'agents', 'alerts']) {
    await page.goto(studio(`/analytics/${old}?range=7d`))
    await expect(page).toHaveURL(/\/analytics\/overview\?range=7d$/)
  }
  // The overview's lists open Requests grouped by their dimension.
  await page.getByRole('button', { name: 'All endpoints' }).click()
  await expect(page).toHaveURL(/\/analytics\/requests\?.*groupBy=route/)
  await expect(page.getByTestId('requests-browser')).toHaveAttribute('data-view', 'grouped')
})

test('analytics: live is a toggle on Requests and shows a new request as it arrives', async ({ page, api }) => {
  const tag = uid('e2e.live.')
  await page.goto(studio(`/analytics/requests?tag=${tag}`))
  await page.getByRole('switch', { name: 'Live' }).click()
  await expect(page).toHaveURL(/live=1/)
  await expect(page.getByTestId('live-status')).toHaveAttribute('data-mode', /live|polling/)
  await traffic(api, tag, 1)
  const table = page.getByRole('table', { name: 'Live requests' })
  await expect(table.locator('tbody tr[data-id]')).toHaveCount(1, { timeout: 15_000 })
  // Pause keeps new rows waiting until Resume.
  await page.getByRole('button', { name: 'Pause' }).click()
  await traffic(api, tag, 1)
  await expect(page.getByRole('button', { name: /Resume.*1 new/ })).toBeVisible({ timeout: 15_000 })
  await expect(table.locator('tbody tr[data-id]')).toHaveCount(1)
  await page.getByRole('button', { name: /Resume/ }).click()
  await expect(table.locator('tbody tr[data-id]')).toHaveCount(2)
  // The toggle goes back to the log; the address reloads into the live view.
  await page.getByRole('switch', { name: 'Live' }).click()
  await expect(page).not.toHaveURL(/live=1/)
  await expect(page.getByRole('table', { name: 'Requests', exact: true })).toBeVisible()
  await page.goto(studio(`/analytics/requests?tag=${tag}&live=1`))
  // A row opens the request's page.
  await table.locator('a[data-row-focus]').first().click()
  await expect(page.getByTestId('request-detail')).toBeVisible()
  await expect(page.getByTestId('request-sources')).toContainText(tag)
})

test('analytics: Requests groups by tag, client and endpoint, and a group opens its log', async ({ page, api }) => {
  const tag = uid('e2e.src.')
  await traffic(api, tag, 3)
  await page.goto(studio(`/analytics/requests?range=1h&tag=${tag}`))
  await expect(page.getByTestId('requests-browser')).toHaveAttribute('data-view', 'log')
  // Group by from the control: the URL carries it, the chart and the table replace the log.
  await page.getByTestId('requests-group').click()
  await page.getByRole('option', { name: 'Tag', exact: true }).click()
  await expect(page).toHaveURL(/groupBy=tag/)
  const byTag = page.getByRole('table', { name: 'Requests by tag' })
  await expect(byTag.locator('tbody tr[data-group-value]')).toHaveAttribute('data-group-value', tag, { timeout: 15_000 })
  await expect(page.getByRole('img', { name: 'Requests by tag' })).toBeVisible()
  await expect(byTag.getByRole('columnheader', { name: /p95/ })).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Live' })).toHaveCount(0)
  await page.getByTestId('requests-group').click()
  await page.getByRole('option', { name: 'Client', exact: true }).click()
  await expect(page).toHaveURL(/groupBy=client/)
  await expect(page.getByRole('table', { name: 'Requests by client' })).toContainText('separe-js')
  // The address alone reproduces a grouped view (what Endpoints and Agents were).
  await page.goto(studio(`/analytics/requests?range=1h&tag=${tag}&groupBy=route`))
  const byRoute = page.getByRole('table', { name: 'Requests by endpoint' })
  await expect(byRoute).toContainText('/data/query/')
  await page.goto(studio('/analytics/requests?range=7d&groupBy=tool'))
  await expect(page.getByRole('table', { name: 'Requests by mcp tool' }).locator('tbody tr').first()).toBeVisible()
  // A row opens the log of that group; Nothing goes back to the whole log.
  await page.goto(studio(`/analytics/requests?range=1h&tag=${tag}&groupBy=client`))
  await page.getByRole('table', { name: 'Requests by client' }).locator('a[data-row-focus]').first().click()
  await expect(page).toHaveURL(/client=separe-js/)
  await expect(page).not.toHaveURL(/groupBy=/)
  await expect(page.getByRole('table', { name: 'Requests', exact: true }).locator('tbody tr[data-id]')).toHaveCount(3)
  await page.getByRole('tab', { name: 'Usage' }).click()
  await expect(page.getByRole('table', { name: 'Usage per month' })).toBeVisible()
  await expect(page.getByRole('table', { name: 'Content per dataset' })).toContainText('production')
})

test('TES-766: Slow, the Duration filter, p95 and max per endpoint, and the latency chart open slow requests', async ({ page }) => {
  await page.goto(studio('/analytics/requests?range=7d'))
  const rows = page.getByRole('table', { name: 'Requests', exact: true }).locator('tbody tr[data-id]')
  await expect(rows.first()).toBeVisible()
  // Slow: the project's threshold (the demo keeps the default 200 ms), slowest first.
  await page.getByTestId('slow-toggle').click()
  await expect(page).toHaveURL(/ms=200\.\./)
  await expect(page).toHaveURL(/sort=ms/)
  await expect(page.getByTestId('filter-chip-ms')).toContainText('≥ 200 ms')
  await expect(rows.first()).toBeVisible()
  await expect.poll(() => rows.evaluateAll((els) => els.every((e) => Number(e.getAttribute('data-ms')) >= 200))).toBe(true) // the filtered page replaces the rows
  await page.getByTestId('slow-toggle').click()
  await expect(page).not.toHaveURL(/ms=/)
  // Duration from the Filter menu: a preset, then a custom range from the chip.
  await page.getByTestId('add-filter').click()
  await page.getByRole('option', { name: /^Duration/ }).click()
  const editor = page.getByTestId('range-editor-ms')
  await editor.getByText('≥ 1 s').click()
  await editor.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/ms=1000\.\./)
  await expect(page.getByTestId('filter-chip-ms')).toContainText('Duration')
  await expect(page.getByTestId('filter-chip-ms')).toContainText('≥ 1 s')
  await page.getByTestId('filter-chip-ms').getByRole('button', { name: /^Edit filter/ }).click()
  await page.getByTestId('range-editor-ms').getByText('Custom range').click()
  await page.getByLabel('At least (ms)').fill('100')
  await page.getByLabel('At most (ms)').fill('500')
  await page.getByTestId('range-editor-ms').getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/ms=100\.\.500/)
  // Grouped by endpoint: p50, p95 and max, sortable by p95.
  await page.goto(studio('/analytics/requests?range=7d&groupBy=route&sort=p95'))
  const byRoute = page.getByRole('table', { name: 'Requests by endpoint' })
  await expect(byRoute.getByRole('columnheader', { name: /p95/ })).toBeVisible()
  await expect(byRoute.getByRole('columnheader', { name: /Max/ })).toBeVisible()
  await byRoute.locator('a[data-row-focus]').first().click()
  await expect(page).toHaveURL(/sort=ms/)
  // Overview: Slow requests above the latency chart.
  await page.goto(studio('/analytics?range=7d'))
  await page.getByTestId('latency-slow-requests').click()
  await expect(page).toHaveURL(/\/analytics\/requests\?.*ms=200\.\./)
})

test('TES-764: scanners are hidden with the Studio, out of Errors, and the menu shows them', async ({ page }) => {
  await page.goto(studio('/analytics/requests?range=7d&status=error'))
  const rows = page.getByRole('table', { name: 'Requests', exact: true }).locator('tbody tr[data-id]')
  await expect(rows.first()).toBeVisible()
  expect(await rows.evaluateAll((els) => els.some((e) => e.getAttribute('data-source') === 'scanner'))).toBe(false)
  await page.getByTestId('hidden-sources').click()
  await expect(page.getByText('Scanner 404s are not in Errors while scanners are hidden.')).toBeVisible()
  await page.getByTestId('show-scanner').click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/scanner=show/)
  await expect.poll(() => rows.evaluateAll((els) => els.some((e) => e.getAttribute('data-source') === 'scanner'))).toBe(true)
  // A source filter that names scanners shows them too.
  await page.goto(studio('/analytics/requests?range=7d&source=scanner'))
  await expect(rows.first()).toHaveAttribute('data-source', 'scanner')
})

test('analytics: settings page and the dashboard card', async ({ page }) => {
  await page.goto(studio('/analytics'))
  await page.getByTestId('analytics-page').getByRole('tab', { name: 'Settings', exact: true }).click() // TES-824: the last tab
  await expect(page).toHaveURL(/\/analytics\/settings$/)
  await expect(page.getByTestId('analytics-settings')).toBeVisible()
  await expect(page.getByLabel('Request log sampling')).toBeHidden() // TES-969: under Advanced while it is the default
  await page.getByTestId('analytics-advanced-toggle').click()
  await page.getByLabel('Request log sampling').click()
  await page.getByRole('option', { name: 'Half (50%)' }).click()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Analytics settings saved')).toBeVisible()
  await page.getByLabel('Request log sampling').click()
  await page.getByRole('option', { name: 'Every request (100%)' }).click()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByText('Analytics settings saved').first()).toBeVisible()
  // A late reload with other storage figures keeps what the person changed right after Save.
  let reloads = 0
  await page.route(/\/analytics\/[^?]*settings/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const r = await route.fetch(), body = await r.json()
    await new Promise((done) => setTimeout(done, 1000))
    await route.fulfill({ response: r, json: { ...body, storage: { ...body.storage, e2e: ++reloads } } })
  })
  await page.getByLabel('Request log sampling').click()
  await page.getByRole('option', { name: 'Half (50%)' }).click()
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  const reloaded = page.waitForResponse((r) => r.url().includes('settings') && r.request().method() === 'GET')
  await page.getByLabel('Request log sampling').click()
  await page.getByRole('option', { name: 'Every request (100%)' }).click()
  await reloaded
  await expect.poll(() => reloads).toBeGreaterThan(0)
  await expect(page.getByLabel('Request log sampling')).toContainText('Every request (100%)')
  await page.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByRole('button', { name: 'Save settings' })).toBeDisabled()
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  // The alert rules are the second section of the same page, with its own address.
  await page.getByRole('tab', { name: 'Alerts' }).click()
  await expect(page).toHaveURL(/\/analytics\/settings\/alerts$/)
  await expect(page.getByTestId('analytics-alerts')).toBeVisible()
  await expect(page.getByRole('table', { name: 'Alert history' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save settings' })).toHaveCount(0)
  // Dashboard: the 7-day card (on the demo's Site health tab) opens Analytics.
  await page.goto(studio('/dashboard?tab=site-health'))
  const card = page.getByTestId('dashboard-analytics')
  await expect(card.getByText('p95 latency')).toBeVisible()
  await card.getByRole('link', { name: 'Open analytics' }).click()
  await expect(page).toHaveURL(/\/production\/analytics$/)
})

test('analytics: every tab fits a 375 px screen', async ({ page }) => {
  test.setTimeout(90_000)
  await page.setViewportSize({ width: 375, height: 812 })
  for (const tab of ['', '/requests', '/requests?groupBy=route', '/requests?groupBy=source', '/requests?live=1', '/queries', '/usage', '/settings', '/settings/alerts']) {
    await page.goto(studio(`/analytics${tab}${tab.includes('?') ? '&' : '?'}range=7d`))
    await expect(page.getByTestId('analytics-page').getByRole('heading', { level: 1 })).toBeVisible()
    await expect(page.locator('[data-slot=skeleton]')).toHaveCount(0, { timeout: 15_000 })
    expect(await noOverflow(page), `horizontal overflow on ${tab || 'overview'}`).toBeLessThanOrEqual(1)
  }
})
