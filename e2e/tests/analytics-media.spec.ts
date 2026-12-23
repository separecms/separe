// TES-983: media traffic per file. Analytics › Media (the lists, the filters it shares with the other tabs), the Traffic
// tab of a file, the library's sort by requests and its filter for used files nobody asked for; nothing of it for people
// who do not read analytics. The numbers are the demo's synthetic traffic (src/analytics/demo-media.ts).
import { test, expect, studio, PID, seeded } from '../support/fixtures.ts'

test('analytics: Media lists the busiest files, the missing ones and the websites', async ({ page }) => {
  await page.goto(studio('/analytics?range=30d'))
  await page.getByTestId('analytics-tab-media').click()
  await expect(page).toHaveURL(/\/analytics\/media\?range=30d/)
  await expect(page.getByTestId('media-counts-note')).toContainText('requests that reached Separe')
  await expect(page.getByTestId('media-days')).toContainText('whole days in UTC')
  await expect(page.getByRole('img', { name: 'Requests per day' })).toBeVisible()
  const rows = (name: string) => page.getByRole('table', { name }).locator('tbody tr')
  await expect(rows('Busiest files')).toHaveCount(25)
  const requests = async () => (await rows('Busiest files').locator('td:nth-child(2) span').evaluateAll((xs) => xs.map((x) => Number(x.getAttribute('title')?.split(',').slice(0, -1).join('').replace(/\D/g, '')))))
  const sorted = await requests()
  expect(sorted).toEqual([...sorted].sort((a, b) => b - a))
  // The finding opens its list, which is in the address.
  await page.getByRole('list', { name: 'Insights' }).getByRole('listitem').filter({ hasText: 'still asked for' }).getByRole('button', { name: 'View' }).click()
  await expect(page).toHaveURL(/list=missing/)
  await expect(rows('Missing files')).toHaveCount(1)
  await expect(rows('Missing files').first()).toContainText(`/images/${PID}/production/`)
  await page.getByTestId('media-list-origins').click()
  await expect(rows('Websites')).toHaveCount(3)
  // A website is a filter for the whole tab.
  await rows('Websites').filter({ hasText: 'partner-agency.example' }).getByRole('button').first().click()
  await expect(rows('Websites')).toHaveCount(1)
  await page.getByTestId('media-list-files').click()
  await expect(rows('Busiest files')).toHaveCount(1)
  // The search narrows the list; the other tabs do not keep the list.
  await page.getByRole('textbox', { name: 'Search files' }).fill('nothing-is-called-this')
  await expect(page.getByText('No requests for files', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(rows('Busiest files')).toHaveCount(25)
})

test('media: a file shows its traffic, and the library sorts by it', async ({ page }) => {
  await page.goto(studio('/media?view=list'))
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-sort').click()
  await page.getByRole('option', { name: 'Requests in 90 days' }).click()
  await page.keyboard.press('Escape')
  await expect(page).toHaveURL(/sort=requests/)
  await expect(page.getByRole('columnheader', { name: 'Requests' })).toBeVisible()
  const first = page.getByRole('row').nth(1)
  await expect(first).toContainText(/\d,\d{3}/)
  await first.getByRole('link').or(first.getByRole('button')).first().click()
  await page.getByRole('tab', { name: 'Traffic' }).click()
  const block = page.getByTestId('asset-traffic')
  await expect(block.getByRole('img', { name: 'Requests per day' })).toBeVisible()
  await expect(block.getByText('localhost:3000').first()).toBeVisible()
  // The filter: the demo's files are new, so nothing can be said to be unasked for.
  await page.goto(studio('/media?usage=unrequested'))
  await expect(page.getByText('Used, no request in 90 days')).toBeVisible()
  await expect(page.getByTestId('no-matches')).toContainText('at least 90 days old')
})

test('media: an editor who does not read analytics sees no traffic', async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: seeded.url, storageState: { cookies: [], origins: [] }, viewport: test.info().project.use.viewport })
  expect((await ctx.request.post('/v1/auth/login', { data: { email: 'mira@example.com', password: 'demo' } })).ok()).toBe(true)
  const page = await ctx.newPage()
  // A link with the sort opens the plain library.
  await page.goto(studio('/media?view=list&sort=requests'))
  await expect(page.getByRole('row').nth(1)).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Requests' })).toHaveCount(0)
  await page.getByTestId('list-display').click()
  await page.getByTestId('list-display-sort').click()
  await expect(page.getByRole('option', { name: 'Uploaded' })).toBeVisible()
  await expect(page.getByRole('option', { name: 'Requests in 90 days' })).toHaveCount(0)
  const { assets } = await (await ctx.request.get(`/p/${PID}/v1/assets/production?pageSize=1`)).json()
  await page.goto(studio(`/media/${assets[0]._id}`))
  await expect(page.getByRole('tab', { name: 'Usage' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Traffic' })).toHaveCount(0)
  await ctx.close()
})
