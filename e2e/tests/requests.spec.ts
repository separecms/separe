// TES-357: Analytics › Requests (0.32; was Settings › Traffic › Requests) for technical people: the request browser (filters in the URL, keyboard)
// and a request's own page (prev/next, sections), on desktop and at 375 px.
// TES-517 (0.70): debug capture and replay are gone: the page says that headers and bodies are never stored.
import { test, expect, studio, PID, uid } from '../support/fixtures.ts'

const list = (q = '') => studio(`/analytics/requests${q}`)
/** The row links of the request table (0.32: the shared paged table). */
const rows = (page: import('@playwright/test').Page) => page.getByRole('table', { name: 'Requests' }).locator('a[data-row-focus]')
const statuses = (page: import('@playwright/test').Page) => page.getByRole('table', { name: 'Requests' }).locator('tbody tr[data-status]')

test('request browser: filters in the URL, keyboard navigation, the detail page with newer / older', async ({ page }) => {
  await page.goto(list('?range=7d'))
  await expect(rows(page).first()).toBeVisible()
  // Status class from the toolbar: the URL keeps it and every row matches.
  await page.getByRole('radio', { name: '4xx', exact: true }).click()
  await expect(page).toHaveURL(/status=4xx/)
  await expect.poll(() => statuses(page).evaluateAll((els) => els.length > 0 && els.every((e) => /^4\d\d$/.test(e.getAttribute('data-status') ?? '')))).toBe(true)
  // A minimum duration from "More" is the ms dimension of the one filter grammar (TES-517 B17); a chip shows and removes it.
  await page.getByRole('button', { name: 'More filters' }).click()
  await page.getByLabel('Duration (ms)').fill('0')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/[?&]ms=0\.\./)
  await expect.poll(() => statuses(page).count()).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Remove filter Duration ≥ 0 ms' }).click()
  await expect(page).not.toHaveURL(/[?&]ms=/)
  // A range nobody's requests reach empties the list; an invalid duration cannot be applied.
  await page.getByRole('button', { name: 'More filters' }).click()
  await page.getByLabel('Duration (ms)').fill('500..x')
  await expect(page.getByRole('button', { name: 'Apply' })).toBeDisabled()
  await page.getByLabel('Duration (ms)').fill('9000000..')
  await page.getByRole('button', { name: 'Apply' }).click()
  await expect(page).toHaveURL(/[?&]ms=9000000\.\./)
  await expect(page.getByText('No request matches these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Remove filter Duration ≥ 9000000 ms' }).click()
  // A reload keeps the filters.
  await page.reload()
  await expect(page.getByRole('radio', { name: '4xx', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(rows(page).nth(1)).toBeVisible()
  // Keyboard: j moves to the next row, Enter opens it.
  await page.keyboard.press('j')
  await page.keyboard.press('j')
  await expect(rows(page).nth(1)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/analytics\/requests\/\d+\?.*status=4xx/)
  const detail = page.getByTestId('request-detail')
  await expect(detail).toBeVisible()
  await expect(detail.getByRole('tab', { name: 'Error' })).toBeVisible()
  const first = page.url()
  const firstId = await detail.getByTestId('request-id').textContent()
  await detail.getByRole('button', { name: /Older/ }).click()
  await expect(page).not.toHaveURL(first)
  await expect(detail.getByTestId('request-id')).not.toHaveText(firstId!)
  await page.keyboard.press('k')
  await expect(page).toHaveURL(first)
  // Sections: timing waterfall and the error.
  await detail.getByRole('tab', { name: 'Timing' }).click()
  await expect(page.getByTestId('waterfall')).toBeVisible()
  await detail.getByRole('tab', { name: 'Error' }).click()
  await expect(page.getByTestId('request-error')).toBeVisible()
  // The request section has the URL and its parameters; headers and bodies are never stored.
  await detail.getByRole('tab', { name: 'Request', exact: true }).click()
  await expect(page.getByTestId('request-not-stored')).toContainText('Headers and bodies are never stored.')
  await expect(detail.getByRole('tab', { name: 'Response' })).toHaveCount(0)
  await expect(page.getByTestId('replay-open')).toHaveCount(0)
  await expect(page.getByTestId('capture-button')).toHaveCount(0)
  await page.getByRole('link', { name: 'All requests' }).click()
  await expect(page).toHaveURL(/\/analytics\/requests\?.*status=4xx/)
})

test('a request by its id: the query of a GET request, copy as curl, and no capture routes', async ({ page, api }) => {
  const rid = uid('e2e-req-')
  const res = await api.get(`/p/${PID}/v1/data/query/production?query=${encodeURIComponent('count(*[_type == "post"])')}`, { headers: { 'x-request-id': rid } })
  expect(res.ok()).toBeTruthy()
  expect(res.headers()['x-request-id']).toBe(rid)
  await page.goto(list(`?requestId=${rid}`))
  await expect(page.getByTestId('request-chip-requestId')).toContainText(rid)
  await rows(page).first().click()
  const detail = page.getByTestId('request-detail')
  await expect(detail.getByTestId('request-id')).toHaveText(rid)
  await detail.getByRole('tab', { name: 'Query' }).click()
  await expect(detail.getByText("From the request's query string.")).toBeVisible()
  await detail.getByRole('button', { name: 'Copy as' }).click()
  await expect(page.getByRole('menuitem', { name: 'curl' })).toBeVisible()
  await page.keyboard.press('Escape')
  // The API has no capture or replay routes any more.
  expect((await api.get(`/v1/projects/${PID}/analytics/capture`)).status()).toBe(404)
  expect((await api.post(`/v1/projects/${PID}/analytics/capture`, { data: { minutes: 15 } })).status()).toBe(404)
})

test('requests: list and detail fit a 375 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const overflow = () => page.evaluate(() => {
    let box = (document.querySelector('[data-testid="analytics-page"]') as HTMLElement).parentElement
    while (box && getComputedStyle(box).overflowX === 'visible') box = box.parentElement
    const scroller = box ?? document.documentElement
    return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, scroller.scrollWidth - scroller.clientWidth)
  })
  await page.goto(list('?range=7d'))
  await expect(rows(page).first()).toBeVisible()
  expect(await overflow()).toBeLessThanOrEqual(1)
  await rows(page).first().click()
  await expect(page.getByTestId('request-detail')).toBeVisible()
  for (const tab of ['Overview', 'Timing', 'Request', 'Related']) {
    await page.getByTestId('request-detail').getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
    expect(await overflow(), `overflow on ${tab}`).toBeLessThanOrEqual(1)
  }
})
