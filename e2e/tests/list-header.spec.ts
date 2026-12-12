// TES-779: the one list header of the list screens (components/app/list-header), on the Trash: the search, a filter
// chip, the sort in Display, all of it in the URL (a reload keeps the view), Copy link to this view, and J / K / X with
// the bulk bar that takes the header's place. The other screens' own specs cover their filters. Desktop only.
import { test, expect, createDoc, studio, uid, PID } from '../support/fixtures.ts'

const del = (api: import('@playwright/test').APIRequestContext, id: string) =>
  api.post(`/p/${PID}/v1/data/actions/production`, { data: { actions: [{ actionType: 'sanity.action.document.delete', publishedId: id }] } })

test('list header: search, filter chip, sort, the URL, Copy link and J / K / X selection', async ({ page, api }) => {
  const tag = uid('lh')
  const ids = await Promise.all(['Gamma', 'Alpha', 'Beta'].map((n) => createDoc(api, 'author', { name: `${tag} ${n}` }, { publish: true })))
  for (const id of ids) expect((await del(api, id)).ok()).toBe(true)
  // Copy link writes to the clipboard: keep what it writes (no permission prompt, no dialog).
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t: string) => { (window as unknown as { copied: string }).copied = t } } })
  })
  try {
    await page.goto(studio('/trash'))
    const header = page.getByTestId('trash-header')
    const rows = page.getByTestId('trash-row')

    // Search: in the URL.
    await header.getByRole('textbox', { name: 'Search the Trash' }).fill(tag)
    await expect(page).toHaveURL(new RegExp(`q=${tag}`))
    await expect(rows).toHaveCount(3)
    await expect(page.getByTestId('list-count')).toHaveText('3 items')

    // Filter: a field, then a value; it shows as a chip and goes to the URL.
    await page.getByTestId('add-filter').click()
    await page.getByRole('option', { name: /^Deleted(?! by)/ }).click()
    await page.getByRole('option', { name: 'Last 24 hours' }).click()
    await expect(page).toHaveURL(/when=24h/)
    await expect(page.getByTestId('filter-chip-when')).toContainText('Last 24 hours')
    await expect(rows).toHaveCount(3)

    // Sort: in Display, also in the URL.
    await page.getByTestId('list-display').click()
    await page.getByTestId('list-display-sort').click()
    await page.getByRole('option', { name: 'Title' }).click()
    await page.keyboard.press('Escape')
    await expect(page).toHaveURL(/sort=title/)
    await expect(rows.first()).toContainText(`${tag} Alpha`)
    await expect(page.getByTestId('list-display')).toHaveAccessibleName(/sorted by Title/)

    // A reload opens the same view.
    await page.reload()
    await expect(header.getByRole('textbox', { name: 'Search the Trash' })).toHaveValue(tag)
    await expect(page.getByTestId('filter-chip-when')).toContainText('Last 24 hours')
    await expect(rows).toHaveCount(3)
    await expect(rows.first()).toContainText(`${tag} Alpha`)

    // Copy link to this view: the address with the search, the filter and the sort.
    await page.getByTestId('list-copy-link').click()
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Link to this view copied' })).toBeVisible()
    const copied = await page.evaluate(() => (window as unknown as { copied?: string }).copied ?? '')
    const link = new URL(copied)
    expect(link.pathname).toMatch(/\/trash$/)
    expect(link.searchParams.get('q')).toBe(tag)
    expect(link.searchParams.get('when')).toBe('24h')
    expect(link.searchParams.get('sort')).toBe('title')

    // TES-797: Display's Group by and Properties, in the URL; Reset goes back to the list's default.
    const table = page.getByTestId('trash-list')
    await expect(table.getByRole('columnheader', { name: 'Kept until' })).toBeVisible()
    await page.getByTestId('list-display').click()
    await page.getByTestId('list-display-group').click()
    await page.getByRole('option', { name: 'Type' }).click()
    await expect(page).toHaveURL(/group=type/)
    await page.getByTestId('list-prop-expires').click()
    await expect(page).toHaveURL(/props=/)
    await page.keyboard.press('Escape')
    await expect(table.getByTestId('table-group')).toHaveCount(1)
    await expect(table.getByTestId('table-group')).toContainText('Author')
    await expect(table.getByRole('columnheader', { name: 'Kept until' })).toHaveCount(0)
    await page.reload()
    await expect(table.getByTestId('table-group')).toHaveCount(1)
    await expect(table.getByRole('columnheader', { name: 'Kept until' })).toHaveCount(0)
    await page.getByTestId('list-display').click()
    await page.getByTestId('list-display-reset-view').click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0) // single-key shortcuts wait while a popover is open
    await expect(page).not.toHaveURL(/group=|props=/)
    await expect(table.getByTestId('table-group')).toHaveCount(0)
    await expect(table.getByRole('columnheader', { name: 'Kept until' })).toBeVisible()

    // J / K move between rows, X selects; the bulk bar takes the header's place.
    await page.getByRole('heading', { level: 1, name: 'Trash' }).click()
    await page.keyboard.press('j')
    await page.keyboard.press('x')
    const bar = page.getByTestId('trash-selection')
    await expect(bar).toContainText('1 selected')
    await expect(header.getByRole('textbox', { name: 'Search the Trash' })).toHaveCount(0)
    await page.keyboard.press('j')
    await page.keyboard.press('x')
    await expect(bar).toContainText('2 selected')
    await expect(rows.nth(0)).toHaveAttribute('data-state', 'selected')
    await expect(rows.nth(1)).toHaveAttribute('data-state', 'selected')
    await page.keyboard.press('k')
    await page.keyboard.press('x')
    await expect(bar).toContainText('1 selected')
    await expect(rows.nth(0)).not.toHaveAttribute('data-state', 'selected')
    await bar.getByRole('button', { name: /^Select all 3/ }).click()
    await expect(bar).toContainText('3 selected')
    await bar.getByRole('button', { name: 'Clear selection' }).click()
    await expect(bar).toHaveCount(0)
    await expect(header.getByRole('textbox', { name: 'Search the Trash' })).toBeVisible()

    // Clear all removes the filters and the search.
    await page.getByTestId('list-clear-filters').click()
    await expect(page).not.toHaveURL(/when=|q=/)
  } finally {
    await api.post(`/p/${PID}/v1/trash/production/purge`, { data: { ids } })
  }
})
