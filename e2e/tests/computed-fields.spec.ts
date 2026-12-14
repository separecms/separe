// TES-482 (N2): rollups and formulas in the Studio, on the demo's handbook. A page with backlog items shows its
// computed properties read-only (Open items, Next item due, Overdue) with a tooltip that says how each is computed; the
// handbook's "Open work" view lists, filters and sorts on them; the type builder previews a rollup as you edit it.
import { test, expect, studio, adminApi, PID } from '../support/fixtures.ts'

test('a page shows its rollups and formula read-only, with how they are computed', async ({ page }) => {
  await page.goto(studio('/content/handbook/handbook-technical-seo'))
  const open = page.getByTestId('property-openItems')
  // Two open backlog items (one overdue, one due later); the done one does not count.
  await expect(open.getByTestId('computed-value')).toHaveText('2')
  await expect(page.getByTestId('property-nextItemDue').getByTestId('computed-value')).not.toHaveText(/Empty/)
  await expect(page.getByTestId('property-overdue').getByRole('img', { name: 'Yes' })).toBeVisible()
  // Read-only: nothing to type into, and the tooltip explains it.
  await expect(open.locator('input, textarea, [contenteditable="true"]')).toHaveCount(0)
  await open.getByTestId('computed-info').focus()
  await expect(page.getByTestId('computed-tooltip').first()).toContainText('Rollup: Count of Backlog, where status != "done"')
  await expect(page.getByTestId('computed-tooltip').first()).toContainText('cannot be edited here')
})

test('the Open work view filters and sorts on computed properties; cells are read-only', async ({ page }) => {
  await page.goto(studio('/content/handbook'))
  await page.getByRole('tab', { name: 'Open work' }).or(page.getByRole('button', { name: 'Open work' })).first().click()
  const table = page.getByRole('grid', { name: 'Pages' })
  await expect(table.getByRole('columnheader', { name: /Open items/ })).toBeVisible()
  const cell = table.getByRole('row').filter({ hasText: 'Technical SEO checks' }).locator('td[data-field="openItems"]')
  await expect(cell.getByTestId('computed-value')).toHaveText('2')
  await expect(cell).toHaveAttribute('aria-readonly', 'true')
  // Alt text has only done backlog items: the view's filter (Open items > 0) leaves it out.
  await expect(table.getByRole('row').filter({ hasText: 'Alt text' })).toHaveCount(0)
})

test('the type builder checks and previews a formula as you type', async ({ page }) => {
  // The demo's schema is managed in code: take it over for this run, and give it back afterwards.
  const api = await adminApi()
  expect((await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'live' } })).status()).toBe(200)
  try {
    await page.goto(studio('/schema/handbook'))
    await page.getByTestId('edit-fields').click()
    await page.getByText('Overdue', { exact: true }).first().click()
    const settings = page.getByTestId('computed-settings')
    await expect(settings.getByTestId('formula-expression')).toHaveValue(/nextItemDue/)
    await expect(settings.getByTestId('computed-preview').getByTestId('computed-value')).toBeVisible()
    await settings.getByTestId('formula-expression').fill('count(backlog)')
    await expect(settings.getByTestId('computed-issues')).toContainText('gives a number, but returns is "boolean"')
  } finally {
    await api.put(`/v1/projects/${PID}/schema/owner`, { data: { owner: 'code' } })
  }
})
